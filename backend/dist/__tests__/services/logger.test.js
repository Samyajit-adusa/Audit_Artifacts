"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
describe('logger', () => {
    const originalEnv = process.env;
    beforeEach(() => {
        jest.resetModules();
        process.env = { ...originalEnv };
    });
    afterAll(() => {
        process.env = originalEnv;
    });
    it('defaults to info log level when invalid level is provided', async () => {
        process.env.LOG_LEVEL = 'invalid';
        const { logger } = await Promise.resolve().then(() => __importStar(require('../../services/logger')));
        expect(logger.level).toBe('info');
    });
    it('logs info and suppresses debug at info level', async () => {
        process.env.LOG_LEVEL = 'info';
        process.env.LOG_TIMESTAMPS = 'false';
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const { logger } = await Promise.resolve().then(() => __importStar(require('../../services/logger')));
        logger.info('hello');
        logger.debug('should-not-log');
        expect(logSpy).toHaveBeenCalledWith('[INFO] hello');
        expect(logSpy).not.toHaveBeenCalledWith('[DEBUG] should-not-log');
        logSpy.mockRestore();
    });
    it('normalizes error metadata and omits stack when verbose is disabled', async () => {
        process.env.LOG_LEVEL = 'error';
        process.env.LOG_TIMESTAMPS = 'false';
        process.env.LOG_VERBOSE_ERRORS = 'false';
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const { logger } = await Promise.resolve().then(() => __importStar(require('../../services/logger')));
        logger.error('failed', new Error('boom'));
        expect(errorSpy).toHaveBeenCalledWith('[ERROR] failed', expect.objectContaining({ name: 'Error', message: 'boom', stack: undefined }));
        errorSpy.mockRestore();
    });
});
