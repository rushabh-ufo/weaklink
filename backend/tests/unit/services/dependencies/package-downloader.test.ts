import { downloadWithSizeLimit, PackageTooLargeError } from '../../../../src/services/dependencies/package-downloader';

function fakeResponse(chunks: Uint8Array[], options: { ok?: boolean; status?: number; contentLength?: string } = {}) {
  let index = 0;
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    headers: {
      get: (name: string) => (name === 'content-length' ? (options.contentLength ?? null) : null),
    },
    body: {
      getReader: () => ({
        read: async () => {
          if (index < chunks.length) {
            return { done: false, value: chunks[index++] };
          }
          return { done: true, value: undefined };
        },
      }),
    },
  };
}

describe('downloadWithSizeLimit', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('downloads and concatenates all chunks within the limit', async () => {
    const chunk1 = new Uint8Array([1, 2, 3]);
    const chunk2 = new Uint8Array([4, 5]);
    global.fetch = jest.fn().mockResolvedValue(fakeResponse([chunk1, chunk2])) as never;

    const result = await downloadWithSizeLimit('https://example.com/package.zip', 1024);

    expect(result).toEqual(Buffer.from([1, 2, 3, 4, 5]));
  });

  it('throws PackageTooLargeError if the Content-Length header already exceeds the limit', async () => {
    global.fetch = jest.fn().mockResolvedValue(fakeResponse([], { contentLength: '1000000' })) as never;

    await expect(downloadWithSizeLimit('https://example.com/package.zip', 100)).rejects.toThrow(
      PackageTooLargeError,
    );
  });

  it('aborts and throws PackageTooLargeError if actual bytes received exceed the limit', async () => {
    const bigChunk = new Uint8Array(200);
    global.fetch = jest.fn().mockResolvedValue(fakeResponse([bigChunk])) as never;

    await expect(downloadWithSizeLimit('https://example.com/package.zip', 100)).rejects.toThrow(
      PackageTooLargeError,
    );
  });

  it('throws when the HTTP response is not ok', async () => {
    global.fetch = jest.fn().mockResolvedValue(fakeResponse([], { ok: false, status: 403 })) as never;

    await expect(downloadWithSizeLimit('https://example.com/package.zip', 100)).rejects.toThrow(/403/);
  });
});
