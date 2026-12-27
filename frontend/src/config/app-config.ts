/**
 * `none` is for local development against `sam local start-api`, which does
 * not enforce API Gateway authorizers. `cognito` matches a backend deployed
 * with AuthMode=COGNITO (see docs/authentication.md). A backend deployed with
 * AuthMode=AWS_IAM can't be used from the dashboard at all.
 */
export type AuthConfig =
  | { mode: 'none' }
  | {
      mode: 'cognito';
      /** Hosted sign-in base URL, the stack's CognitoDomain output. */
      domain: string;
      /** The stack's CognitoClientId output. */
      clientId: string;
    };

export interface AppConfig {
  apiBaseUrl: string;
  auth: AuthConfig;
}

export function readAuthConfig(env: Partial<ImportMetaEnv>): AuthConfig {
  const mode = env.VITE_AUTH_MODE ?? 'none';
  if (mode === 'none') return { mode: 'none' };
  if (mode !== 'cognito') {
    throw new Error(`VITE_AUTH_MODE must be "cognito" or "none", got "${mode}"`);
  }
  const domain = env.VITE_COGNITO_DOMAIN?.replace(/\/+$/, '');
  const clientId = env.VITE_COGNITO_CLIENT_ID;
  if (!domain || !clientId) {
    throw new Error('VITE_AUTH_MODE=cognito requires VITE_COGNITO_DOMAIN and VITE_COGNITO_CLIENT_ID');
  }
  return { mode: 'cognito', domain, clientId };
}

export const appConfig: AppConfig = {
  apiBaseUrl: import.meta.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:3000',
  auth: readAuthConfig(import.meta.env),
};
