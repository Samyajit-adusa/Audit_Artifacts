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
    const { logger } = await import('../../services/logger');
    expect(logger.level).toBe('info');
  });

  it('logs info and suppresses debug at info level', async () => {
    process.env.LOG_LEVEL = 'info';
    process.env.LOG_TIMESTAMPS = 'false';
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    const { logger } = await import('../../services/logger');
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

    const { logger } = await import('../../services/logger');
    logger.error('failed', new Error('boom'));

    expect(errorSpy).toHaveBeenCalledWith(
      '[ERROR] failed',
      expect.objectContaining({ name: 'Error', message: 'boom', stack: undefined })
    );
    errorSpy.mockRestore();
  });
});
