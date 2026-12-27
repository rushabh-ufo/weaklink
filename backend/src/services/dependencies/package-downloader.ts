export class PackageTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Deployment package exceeds the configured size limit of ${maxBytes} bytes`);
    this.name = 'PackageTooLargeError';
  }
}

/**
 * Downloads a URL into memory, aborting as soon as the response exceeds
 * `maxBytes` — enforced against the actual bytes received, not just a
 * `Content-Length` header (which could be absent or wrong). Used to download
 * a Lambda deployment package from the pre-signed URL `lambda:GetFunction`
 * returns; the caller is responsible for not executing anything from it.
 */
export async function downloadWithSizeLimit(url: string, maxBytes: number): Promise<Buffer> {
  const controller = new AbortController();
  const response = await fetch(url, { signal: controller.signal });
  if (!response.ok) {
    throw new Error(`Failed to download package: HTTP ${response.status}`);
  }
  if (!response.body) {
    throw new Error('Failed to download package: empty response body');
  }

  const contentLength = response.headers.get('content-length');
  if (contentLength && Number.parseInt(contentLength, 10) > maxBytes) {
    controller.abort();
    throw new PackageTooLargeError(maxBytes);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        controller.abort();
        throw new PackageTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  }

  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}
