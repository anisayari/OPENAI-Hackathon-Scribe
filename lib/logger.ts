// Do not persist manuscript text, transcripts or provider payloads. The only
// diagnostic fields are a known endpoint, a timestamp and success/failure.
export class APILogger {
  log(endpoint: string, _request: unknown, _response: unknown, error?: unknown) {
    if (process.env.SCRIBE_LOG_STATUS !== '1') return;
    console.info(JSON.stringify({
      timestamp: new Date().toISOString(),
      endpoint: endpoint === 'analyze-script' ? endpoint : 'other',
      status: error ? 'failed' : 'completed',
    }));
  }

  async logAsync(endpoint: string, request: unknown, response: unknown, error?: unknown) {
    this.log(endpoint, request, response, error);
  }
}

export const apiLogger = new APILogger();
