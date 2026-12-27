import { extname } from 'node:path';
import AdmZip from 'adm-zip';
import { LambdaClient, GetFunctionCommand } from '@aws-sdk/client-lambda';
import { DependencyRecord } from '../../models/dependency.model';
import { OutboundDependencyResolver, OutboundResolverContext } from './outbound-dependency-resolver';
import { downloadWithSizeLimit } from './package-downloader';
import { detectDependenciesInSource } from './source-code-pattern-detector';
import { loadConfig } from '../../config/application-config';
import { logger } from '../../utils/logger';
import { targetEnvironmentCredentials } from '../../utils/target-environment-credentials';

const ANALYZABLE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.py']);
/** Skip individual files that are implausibly large to be hand-written source (bundled vendor blobs, sourcemaps, etc.). */
const MAX_ENTRY_SIZE_BYTES = 2 * 1024 * 1024;
/** Safety valve against a package with an enormous number of entries — bounds worst-case work independent of the time budget. */
const MAX_ENTRIES_TO_SCAN = 500;

export interface SourceCodeAnalysisLimits {
  maxPackageSizeBytes: number;
  maxAnalysisDurationMs: number;
}

/**
 * Optional, off-by-default dependency discovery: downloads a function's
 * deployment package (where IAM permissions allow) and statically scans its
 * source files for AWS SDK call sites — see
 * `source-code-pattern-detector.ts`. The package is only ever parsed as a
 * zip archive and read as text; nothing in it is ever executed, imported, or
 * evaluated.
 *
 * Three independent limits bound the cost of this feature, since it is by
 * far the most expensive discovery method (a network download + zip scan per
 * function): a maximum package size (checked twice — against the function's
 * already-known `CodeSize`, and again against actual bytes received while
 * downloading, in case that metadata is stale or wrong), a wall-clock budget
 * for the scan itself, and a cap on how many zip entries are inspected.
 * Hitting any limit stops the scan early and returns whatever was found so
 * far — it never fails the function's overall analysis.
 *
 * Only `Zip`-packaged functions are supported. Container image (`Image`
 * package type) functions have no deployment package to download this way —
 * analyzing their image would require pulling a container image, a
 * different and much heavier operation — so they are skipped.
 */
export class SourceCodeDependencyResolver implements OutboundDependencyResolver {
  private readonly limits: SourceCodeAnalysisLimits;

  constructor(
    private readonly lambdaClient: LambdaClient = new LambdaClient({ credentials: targetEnvironmentCredentials() }),
    limits?: SourceCodeAnalysisLimits,
    private readonly download: (url: string, maxBytes: number) => Promise<Buffer> = downloadWithSizeLimit,
  ) {
    this.limits = limits ?? {
      maxPackageSizeBytes: loadConfig().maxSourceCodePackageSizeBytes,
      maxAnalysisDurationMs: loadConfig().maxSourceCodeAnalysisDurationMs,
    };
  }

  async resolveDependencies(context: OutboundResolverContext): Promise<DependencyRecord[]> {
    if (context.packageType !== 'Zip') {
      logger.info('Skipping source-code analysis: not a Zip-packaged function', {
        functionArn: context.functionArn,
        packageType: context.packageType,
      });
      return [];
    }

    if (context.codeSizeBytes > this.limits.maxPackageSizeBytes) {
      logger.info('Skipping source-code analysis: known package size exceeds the configured limit', {
        functionArn: context.functionArn,
        codeSizeBytes: context.codeSizeBytes,
        maxPackageSizeBytes: this.limits.maxPackageSizeBytes,
      });
      return [];
    }

    const codeLocation = await this.fetchCodeLocation(context.functionArn);
    if (!codeLocation) {
      return [];
    }

    let packageBuffer: Buffer;
    try {
      packageBuffer = await this.download(codeLocation, this.limits.maxPackageSizeBytes);
    } catch (error) {
      logger.warn('Skipping source-code analysis: failed to download deployment package', {
        functionArn: context.functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }

    try {
      return this.analyzePackage(packageBuffer, context.functionArn);
    } catch (error) {
      logger.warn('Skipping source-code analysis: failed to read deployment package as a zip archive', {
        functionArn: context.functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async fetchCodeLocation(functionArn: string): Promise<string | undefined> {
    try {
      const response = await this.lambdaClient.send(new GetFunctionCommand({ FunctionName: functionArn }));
      return response.Code?.Location;
    } catch (error) {
      logger.warn('Skipping source-code analysis: failed to fetch deployment package location', {
        functionArn,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  private analyzePackage(packageBuffer: Buffer, functionArn: string): DependencyRecord[] {
    const deadline = Date.now() + this.limits.maxAnalysisDurationMs;
    const zip = new AdmZip(packageBuffer);
    const entries = zip.getEntries();

    const found = new Map<string, DependencyRecord>();
    let scanned = 0;

    for (const entry of entries) {
      if (entry.isDirectory) {
        continue;
      }
      if (Date.now() > deadline) {
        logger.info('Source-code analysis time limit reached; reporting partial results', {
          functionArn,
          scanned,
          totalEntries: entries.length,
        });
        break;
      }
      if (scanned >= MAX_ENTRIES_TO_SCAN) {
        logger.info('Source-code analysis entry-count limit reached; reporting partial results', {
          functionArn,
          totalEntries: entries.length,
        });
        break;
      }
      if (!ANALYZABLE_EXTENSIONS.has(extname(entry.entryName).toLowerCase())) {
        continue;
      }
      if (entry.header.size > MAX_ENTRY_SIZE_BYTES) {
        continue;
      }

      scanned += 1;
      const sourceText = entry.getData().toString('utf8');
      for (const record of detectDependenciesInSource(sourceText, entry.entryName)) {
        const key = `${record.targetType}:${record.targetId}`;
        if (!found.has(key)) {
          found.set(key, record);
        }
      }
    }

    return Array.from(found.values());
  }
}
