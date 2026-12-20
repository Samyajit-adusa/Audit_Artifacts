"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadTemplateFromSharePoint = loadTemplateFromSharePoint;
exports.validateTemplateStructure = validateTemplateStructure;
exports.preloadTemplateCache = preloadTemplateCache;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const axios_1 = __importDefault(require("axios"));
const pizzip_1 = __importDefault(require("pizzip"));
const logger_1 = require("./logger");
const TEMPLATE_CACHE_DIR = path_1.default.resolve(process.cwd(), '..', 'template-cache');
const LOCAL_TEMPLATE_PATH = path_1.default.resolve(process.cwd(), '..', 'Sign-off.docx');
const CACHED_TEMPLATE_PATH = path_1.default.join(TEMPLATE_CACHE_DIR, 'Sign-off-sharepoint.docx');
const CACHE_EXPIRY_MS = Math.max(1, Number(process.env.TEMPLATE_CACHE_EXPIRY_HOURS || 24)) * 60 * 60 * 1000;
const MIN_PLACEHOLDER_COUNT = Math.max(1, Number(process.env.TEMPLATE_MIN_PLACEHOLDER_COUNT || 20));
const TEMPLATE_PLACEHOLDER_MODE = String(process.env.TEMPLATE_PLACEHOLDER_MODE || 'dynamic').trim().toLowerCase();
const TEMPLATE_FORCE_MASTER_PLACEHOLDERS = String(process.env.TEMPLATE_FORCE_MASTER_PLACEHOLDERS || 'true').trim().toLowerCase() !== 'false';
let masterPlaceholderSetCache = null;
function extractPlaceholdersFromXml(xml) {
    const placeholders = new Set();
    for (const match of String(xml || '').matchAll(/\{([^{}]+)\}/g)) {
        const key = String(match[1] || '').trim();
        if (key) {
            placeholders.add(key);
        }
    }
    return placeholders;
}
function readPlaceholdersFromTemplateBuffer(templateContent) {
    const zip = new pizzip_1.default(templateContent);
    const xml = zip.file('word/document.xml')?.asText() || '';
    return extractPlaceholdersFromXml(xml);
}
function getMasterPlaceholderSet() {
    if (masterPlaceholderSetCache) {
        return masterPlaceholderSetCache;
    }
    if (!fs_1.default.existsSync(LOCAL_TEMPLATE_PATH)) {
        throw new Error(`Local placeholder template not found at ${LOCAL_TEMPLATE_PATH}`);
    }
    const localTemplate = fs_1.default.readFileSync(LOCAL_TEMPLATE_PATH);
    masterPlaceholderSetCache = readPlaceholdersFromTemplateBuffer(localTemplate);
    if (masterPlaceholderSetCache.size < MIN_PLACEHOLDER_COUNT) {
        logger_1.logger.warn('[SharePoint Template] Local placeholder master has fewer placeholders than expected threshold.', {
            localPlaceholderCount: masterPlaceholderSetCache.size,
            minPlaceholderCount: MIN_PLACEHOLDER_COUNT,
        });
    }
    return masterPlaceholderSetCache;
}
function missingFromMaster(placeholders) {
    const master = getMasterPlaceholderSet();
    return Array.from(master).filter((key) => !placeholders.has(key));
}
function analyzeTemplatePlaceholders(templateContent) {
    const placeholders = readPlaceholdersFromTemplateBuffer(templateContent);
    const useBaselineMode = TEMPLATE_PLACEHOLDER_MODE === 'baseline';
    const requiredPlaceholders = useBaselineMode ? Array.from(getMasterPlaceholderSet()) : [];
    const missingRequired = requiredPlaceholders.filter((key) => !placeholders.has(key));
    const minPlaceholderCount = useBaselineMode
        ? MIN_PLACEHOLDER_COUNT
        : Math.max(1, Number(process.env.TEMPLATE_MIN_PLACEHOLDER_COUNT_DYNAMIC || 1));
    const compatible = placeholders.size >= minPlaceholderCount && missingRequired.length === 0;
    return {
        placeholders,
        missingRequired,
        compatible,
    };
}
function buildConvertedTemplate(downloadedTemplate, localTemplate) {
    const converted = new pizzip_1.default(downloadedTemplate);
    const local = new pizzip_1.default(localTemplate);
    const filesToOverlay = [
        'word/document.xml',
        'word/_rels/document.xml.rels',
    ];
    for (const filePath of filesToOverlay) {
        const localFile = local.file(filePath);
        if (localFile) {
            converted.file(filePath, localFile.asText());
        }
    }
    return converted.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}
function makeDownloadedTemplatePlaceholderCompatible(downloadedTemplate) {
    const downloadedAnalysis = analyzeTemplatePlaceholders(downloadedTemplate);
    const downloadedMissingFromMaster = missingFromMaster(downloadedAnalysis.placeholders);
    if (downloadedAnalysis.compatible && (!TEMPLATE_FORCE_MASTER_PLACEHOLDERS || downloadedMissingFromMaster.length === 0)) {
        return downloadedTemplate;
    }
    if (!fs_1.default.existsSync(LOCAL_TEMPLATE_PATH)) {
        throw new Error(`Downloaded SharePoint template is not placeholder-compatible and local fallback template is missing at ${LOCAL_TEMPLATE_PATH}`);
    }
    const localTemplate = fs_1.default.readFileSync(LOCAL_TEMPLATE_PATH);
    const localAnalysis = analyzeTemplatePlaceholders(localTemplate);
    const convertedTemplate = buildConvertedTemplate(downloadedTemplate, localTemplate);
    const convertedAnalysis = analyzeTemplatePlaceholders(convertedTemplate);
    const convertedMissingFromMaster = missingFromMaster(convertedAnalysis.placeholders);
    if (convertedAnalysis.compatible && (!TEMPLATE_FORCE_MASTER_PLACEHOLDERS || convertedMissingFromMaster.length === 0)) {
        logger_1.logger.info('[SharePoint Template] Downloaded template converted to placeholder-compatible template using local placeholder master.', {
            convertedPlaceholderCount: convertedAnalysis.placeholders.size,
            masterPlaceholderCount: localAnalysis.placeholders.size,
        });
        return convertedTemplate;
    }
    logger_1.logger.warn('[SharePoint Template] Downloaded template conversion failed compatibility checks. Replacing cache payload with local placeholder template.', {
        downloadedPlaceholderCount: downloadedAnalysis.placeholders.size,
        minPlaceholderCount: MIN_PLACEHOLDER_COUNT,
        missingRequired: downloadedAnalysis.missingRequired,
        missingFromMaster: downloadedMissingFromMaster,
        convertedPlaceholderCount: convertedAnalysis.placeholders.size,
        convertedMissingRequired: convertedAnalysis.missingRequired,
        convertedMissingFromMaster,
        localPlaceholderCount: localAnalysis.placeholders.size,
    });
    return localTemplate;
}
function normalizeTemplatePath(value) {
    return String(value || '')
        .split('/')
        .map((segment) => segment.trim())
        .filter(Boolean)
        .map((segment) => encodeURIComponent(segment))
        .join('/');
}
function stripKnownLibraryPrefix(pathValue) {
    const normalized = normalizeTemplatePath(pathValue);
    const lower = normalized.toLowerCase();
    if (lower.startsWith('shared documents/')) {
        return normalized.slice('shared documents/'.length);
    }
    if (lower.startsWith('documents/')) {
        return normalized.slice('documents/'.length);
    }
    return normalized;
}
function resolveTemplatePath(rawValue) {
    const input = String(rawValue || '').trim();
    if (!input) {
        return '';
    }
    // Accept full SharePoint browser URLs and convert to drive-relative path.
    if (/^https?:\/\//i.test(input)) {
        try {
            const parsed = new URL(input);
            const decodedPath = decodeURIComponent(parsed.pathname || '');
            // Pattern: /:w:/r/sites/<site>/Shared Documents/<folders>/<file>.docx
            const routeMarker = '/:w:/r/';
            const routeIndex = decodedPath.toLowerCase().indexOf(routeMarker);
            if (routeIndex !== -1) {
                const afterRoute = decodedPath.slice(routeIndex + routeMarker.length).replace(/^\/+/, '');
                const sitePrefixMatch = afterRoute.match(/^sites\/[^/]+\/(.*)$/i);
                if (sitePrefixMatch?.[1]) {
                    return stripKnownLibraryPrefix(sitePrefixMatch[1]);
                }
            }
            // Pattern: /sites/<site>/Shared Documents/<folders>/<file>.docx
            const pathWithoutLead = decodedPath.replace(/^\/+/, '');
            const sitePathMatch = pathWithoutLead.match(/^sites\/[^/]+\/(.*)$/i);
            if (sitePathMatch?.[1]) {
                return stripKnownLibraryPrefix(sitePathMatch[1]);
            }
            return stripKnownLibraryPrefix(pathWithoutLead);
        }
        catch (error) {
            logger_1.logger.warn('[SharePoint Template] Failed to parse SHAREPOINT_TEMPLATE_PATH as URL. Using raw value.', {
                message: error.message,
            });
        }
    }
    return stripKnownLibraryPrefix(input);
}
function deriveSiteFromUrl(url) {
    const parsed = new URL(url);
    const siteHost = parsed.hostname;
    const sitePath = parsed.pathname
        .replace(/^\/+/, '')
        .replace(/\/+$/, '');
    return { siteHost, sitePath };
}
function getSharePointTemplateConfig() {
    const tenantId = String(process.env.SHAREPOINT_TENANT_ID || '').trim();
    const clientId = String(process.env.SHAREPOINT_CLIENT_ID || '').trim();
    const clientSecret = String(process.env.SHAREPOINT_CLIENT_SECRET || '').trim();
    const siteUrl = String(process.env.SHAREPOINT_SITE_URL || '').trim();
    const siteName = String(process.env.SHAREPOINT_SITE_NAME || 'RBSQA').trim();
    let siteHost = 'aholddelhaize.sharepoint.com';
    let sitePath = `sites/${siteName}`;
    if (siteUrl) {
        try {
            const parsed = deriveSiteFromUrl(siteUrl);
            siteHost = parsed.siteHost || siteHost;
            sitePath = parsed.sitePath || sitePath;
        }
        catch (error) {
            logger_1.logger.warn('[SharePoint Template] Invalid SHAREPOINT_SITE_URL. Falling back to SHAREPOINT_SITE_NAME.', {
                siteUrl,
                message: error.message,
            });
        }
    }
    const documentLibrary = String(process.env.SHAREPOINT_TEMPLATE_LIBRARY || 'Documents').trim();
    const templatePath = resolveTemplatePath(String(process.env.SHAREPOINT_TEMPLATE_PATH || 'QA-CoE/Templates/Sign-off.docx').trim());
    return {
        tenantId,
        clientId,
        clientSecret,
        siteHost,
        sitePath,
        documentLibrary,
        templatePath,
    };
}
function validateTemplateConfig(config) {
    if (!config.tenantId || !config.clientId || !config.clientSecret) {
        throw new Error('SharePoint template configuration is missing credentials (SHAREPOINT_TENANT_ID/CLIENT_ID/CLIENT_SECRET)');
    }
    if (!config.siteHost || !config.sitePath) {
        throw new Error('SharePoint template configuration is missing site details');
    }
    if (!config.documentLibrary || !config.templatePath) {
        throw new Error('SharePoint template configuration is missing template location');
    }
}
async function getAccessToken(config) {
    const tokenUrl = `https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`;
    const body = new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: config.clientId,
        client_secret: config.clientSecret,
        scope: 'https://graph.microsoft.com/.default',
    });
    const response = await axios_1.default.post(tokenUrl, body, {
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        timeout: 30000,
    });
    const token = String(response.data?.access_token || '').trim();
    if (!token) {
        throw new Error('Failed to obtain SharePoint access token');
    }
    return token;
}
async function getSiteId(config, accessToken) {
    const siteLookupPath = `${config.siteHost}:/${config.sitePath}`;
    const siteUrl = `https://graph.microsoft.com/v1.0/sites/${siteLookupPath}`;
    const response = await axios_1.default.get(siteUrl, {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
        },
        timeout: 30000,
    });
    const siteId = String(response.data?.id || '').trim();
    if (!siteId) {
        throw new Error(`Unable to resolve SharePoint site: ${siteLookupPath}`);
    }
    return siteId;
}
async function getDriveId(config, siteId, accessToken) {
    const drivesUrl = `https://graph.microsoft.com/v1.0/sites/${siteId}/drives`;
    const response = await axios_1.default.get(drivesUrl, {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
        },
        timeout: 30000,
    });
    const drives = response.data?.value || [];
    const expectedName = config.documentLibrary.toLowerCase();
    const matched = drives.find((drive) => String(drive.name || '').trim().toLowerCase() === expectedName);
    const fallback = drives.find((drive) => String(drive.name || '').trim().toLowerCase() === 'documents');
    const driveId = String((matched?.id || fallback?.id || '')).trim();
    if (!driveId) {
        const driveNames = drives.map((drive) => String(drive.name || '').trim()).filter(Boolean);
        throw new Error(`Unable to resolve drive '${config.documentLibrary}'. Available drives: ${driveNames.join(', ') || 'none'}`);
    }
    return driveId;
}
async function downloadTemplateFromSharePoint(config) {
    validateTemplateConfig(config);
    logger_1.logger.info('[SharePoint Template] Attempting to download template', {
        siteHost: config.siteHost,
        sitePath: config.sitePath,
        documentLibrary: config.documentLibrary,
        templatePath: config.templatePath,
    });
    const accessToken = await getAccessToken(config);
    const siteId = await getSiteId(config, accessToken);
    const driveId = await getDriveId(config, siteId, accessToken);
    const encodedTemplatePath = normalizeTemplatePath(config.templatePath)
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
    const templateUrl = `https://graph.microsoft.com/v1.0/drives/${driveId}/root:/${encodedTemplatePath}:/content`;
    const response = await axios_1.default.get(templateUrl, {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/octet-stream',
        },
        responseType: 'arraybuffer',
        timeout: 45000,
    });
    const buffer = Buffer.from(response.data);
    if (buffer.length === 0) {
        throw new Error('Downloaded template is empty');
    }
    logger_1.logger.info('[SharePoint Template] Template downloaded successfully', {
        sizeBytes: buffer.length,
    });
    return buffer;
}
function isCacheValid() {
    if (!fs_1.default.existsSync(CACHED_TEMPLATE_PATH)) {
        return false;
    }
    try {
        const stats = fs_1.default.statSync(CACHED_TEMPLATE_PATH);
        const ageMs = Date.now() - stats.mtimeMs;
        if (ageMs >= CACHE_EXPIRY_MS) {
            return false;
        }
        const cachedTemplate = fs_1.default.readFileSync(CACHED_TEMPLATE_PATH);
        const analysis = analyzeTemplatePlaceholders(cachedTemplate);
        const missingMaster = missingFromMaster(analysis.placeholders);
        const cacheCompatible = analysis.compatible && (!TEMPLATE_FORCE_MASTER_PLACEHOLDERS || missingMaster.length === 0);
        if (!cacheCompatible) {
            logger_1.logger.warn('[SharePoint Template] Cached template is stale or incompatible. Forcing refresh.', {
                cachePath: CACHED_TEMPLATE_PATH,
                placeholderCount: analysis.placeholders.size,
                minPlaceholderCount: MIN_PLACEHOLDER_COUNT,
                missingRequired: analysis.missingRequired,
                missingFromMaster: missingMaster,
                forceMasterPlaceholders: TEMPLATE_FORCE_MASTER_PLACEHOLDERS,
            });
            return false;
        }
        return true;
    }
    catch (error) {
        logger_1.logger.warn('[SharePoint Template] Cache validity check failed', {
            message: error.message,
        });
        return false;
    }
}
async function loadTemplateFromSharePoint(options = {}) {
    const { forceRefresh = false, fallbackToLocal = true } = options;
    if (!forceRefresh && isCacheValid()) {
        logger_1.logger.info('[SharePoint Template] Using cached template', {
            cachePath: CACHED_TEMPLATE_PATH,
        });
        return { path: CACHED_TEMPLATE_PATH, source: 'cache' };
    }
    try {
        const config = getSharePointTemplateConfig();
        const downloadedTemplateBuffer = await downloadTemplateFromSharePoint(config);
        const templateBuffer = makeDownloadedTemplatePlaceholderCompatible(downloadedTemplateBuffer);
        if (!fs_1.default.existsSync(TEMPLATE_CACHE_DIR)) {
            fs_1.default.mkdirSync(TEMPLATE_CACHE_DIR, { recursive: true });
        }
        fs_1.default.writeFileSync(CACHED_TEMPLATE_PATH, templateBuffer);
        logger_1.logger.info('[SharePoint Template] Template cached', {
            cachePath: CACHED_TEMPLATE_PATH,
        });
        return { path: CACHED_TEMPLATE_PATH, source: 'sharepoint' };
    }
    catch (error) {
        const axiosError = error;
        logger_1.logger.warn('[SharePoint Template] Failed to load from SharePoint', {
            message: axiosError.message,
            status: axiosError.response?.status,
            fallbackToLocal,
        });
        if (fallbackToLocal && fs_1.default.existsSync(LOCAL_TEMPLATE_PATH)) {
            logger_1.logger.info('[SharePoint Template] Falling back to local template', {
                localTemplatePath: LOCAL_TEMPLATE_PATH,
            });
            return { path: LOCAL_TEMPLATE_PATH, source: 'local' };
        }
        throw new Error('Failed to load template from SharePoint and local fallback is not available');
    }
}
async function validateTemplateStructure(templatePath) {
    try {
        const templateContent = fs_1.default.readFileSync(templatePath);
        const analysis = analyzeTemplatePlaceholders(templateContent);
        const useBaselineMode = TEMPLATE_PLACEHOLDER_MODE === 'baseline';
        const masterCount = useBaselineMode ? getMasterPlaceholderSet().size : undefined;
        const missingMaster = missingFromMaster(analysis.placeholders);
        const valid = analysis.compatible && (!TEMPLATE_FORCE_MASTER_PLACEHOLDERS || missingMaster.length === 0);
        logger_1.logger.info('[SharePoint Template] Template structure validated', {
            templatePath,
            placeholderCount: analysis.placeholders.size,
            compatible: valid,
            masterPlaceholderCount: masterCount,
            placeholderMode: TEMPLATE_PLACEHOLDER_MODE,
            forceMasterPlaceholders: TEMPLATE_FORCE_MASTER_PLACEHOLDERS,
        });
        const missingFields = valid
            ? []
            : [
                useBaselineMode
                    ? `Template placeholders are not compatible with local Sign-off.docx master. Found ${analysis.placeholders.size}, local master has ${masterCount}.`
                    : `Template placeholders are not compatible in dynamic mode. Found ${analysis.placeholders.size}.`,
                ...analysis.missingRequired.map((key) => `Missing placeholder: ${key}`),
                ...missingMaster.map((key) => `Missing from local master baseline: ${key}`),
            ];
        return {
            valid,
            placeholders: analysis.placeholders,
            missingFields,
        };
    }
    catch (error) {
        logger_1.logger.error('[SharePoint Template] Template validation failed', {
            templatePath,
            message: error.message,
        });
        return {
            valid: false,
            placeholders: new Set(),
            missingFields: [error.message],
        };
    }
}
async function preloadTemplateCache() {
    try {
        logger_1.logger.info('[SharePoint Template] Preloading template cache');
        await loadTemplateFromSharePoint({
            forceRefresh: false,
            fallbackToLocal: true,
        });
    }
    catch (error) {
        logger_1.logger.warn('[SharePoint Template] Preload failed (non-critical)', {
            message: error.message,
        });
    }
}
