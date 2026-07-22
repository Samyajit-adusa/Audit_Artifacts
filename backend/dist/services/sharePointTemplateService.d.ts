interface TemplateLoadOptions {
    forceRefresh?: boolean;
    fallbackToLocal?: boolean;
}
export declare function loadTemplateFromSharePoint(options?: TemplateLoadOptions): Promise<{
    path: string;
    source: 'sharepoint' | 'cache' | 'local';
}>;
export declare function validateTemplateStructure(templatePath: string): Promise<{
    valid: boolean;
    placeholders: Set<string>;
    missingFields?: string[];
}>;
export declare function preloadTemplateCache(): Promise<void>;
export {};
