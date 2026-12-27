export type LambdaArchitecture = 'x86_64' | 'arm64';

export type LambdaPackageType = 'Zip' | 'Image';

export interface VpcConfig {
  vpcId: string;
  subnetIds: string[];
  securityGroupIds: string[];
}

export interface DeadLetterConfig {
  targetArn: string;
}

export interface FileSystemConfig {
  arn: string;
  localMountPath: string;
}

export interface InvokeDestinations {
  onSuccess?: string;
  onFailure?: string;
}

export interface LambdaFunctionConfig {
  functionName: string;
  functionArn: string;
  runtime: string;
  memorySizeMb: number;
  timeoutSeconds: number;
  lastModified: string;
  architectures: LambdaArchitecture[];
  executionRoleArn: string;
  handler?: string;
  codeSizeBytes: number;
  packageType: LambdaPackageType;
  environmentVariables: Record<string, string>;
  vpcConfig?: VpcConfig;
  layerArns: string[];
  reservedConcurrency?: number;
  deadLetterConfig?: DeadLetterConfig;
  fileSystemConfigs: FileSystemConfig[];
  destinations?: InvokeDestinations;
  tags: Record<string, string>;
}
