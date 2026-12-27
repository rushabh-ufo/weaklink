# Authentication

Weaklink is self-hosted: each deployment lives in its owner's AWS account and
analyzes that owner's accounts. There are no tenants. Authentication exists
only to keep strangers out. Without it, anyone who found the API URL could
read the account's Lambda/IAM layout and start scans that cost money.

Every route except `GET /health` requires authentication. CORS preflight
(`OPTIONS`) requests are also left open, because browsers send them without
credentials. There is deliberately **no unauthenticated mode**.

## Choosing a mode: the `AuthMode` parameter

| `AuthMode` | Who calls the API | How |
|---|---|---|
| `COGNITO` (default) | The dashboard | Signs in through the stack's Cognito hosted pages, then sends the ID token as `Authorization: Bearer <token>` |
| `AWS_IAM` | CLI, scripts, CI | SigV4-signed requests from an IAM principal allowed `execute-api:Invoke` on the API. The dashboard can't sign requests, so it doesn't work in this mode |

```bash
# Dashboard (default)
sam deploy --parameter-overrides Stage=dev AllowedOrigin=https://weaklink.example.com \
  AuthMode=COGNITO AdminEmail=you@example.com

# API only
sam deploy --parameter-overrides Stage=dev AuthMode=AWS_IAM
```

The parameter switches API Gateway's default authorizer
(`backend/template.yaml`, `AnalyzerApi.Auth`). The Lambda handlers don't read
caller identity, because every signed-in caller has the same access.

## `COGNITO` mode

### What the stack creates

- **User pool** `weaklink-users-<stage>`: sign-in by email, self-signup off,
  12-character minimum password, optional TOTP MFA. The pool is created in
  both modes because SAM always writes the Cognito authorizer into the API
  definition, and API Gateway rejects an authorizer with no pool. In
  `AWS_IAM` mode it stays empty and unused.
- **Admin user** for `AdminEmail` (`COGNITO` only). Cognito emails a
  temporary password; you set a new one at first sign-in. The deploy fails
  early if `AdminEmail` is empty.
- **App client** (`COGNITO` only): a public client with no secret, using the
  authorization-code flow with PKCE. Callback URL `<AllowedOrigin>/auth/callback`,
  sign-out URL `<AllowedOrigin>/`. ID tokens last 60 minutes.
- **Hosted sign-in domain** (`COGNITO` only):
  `https://weaklink-<stage>-<accountId>.auth.<region>.amazoncognito.com`.

### Connecting the dashboard

Set these from the stack outputs before running `npm run build`:

```
VITE_API_BASE_URL=<ApiUrl>
VITE_AUTH_MODE=cognito
VITE_COGNITO_DOMAIN=<CognitoDomain>
VITE_COGNITO_CLIENT_ID=<CognitoClientId>
```

The dashboard must be served from exactly the origin given as
`AllowedOrigin`. Cognito only redirects back to that origin, and the API only
allows CORS from it.

### How sign-in works in the browser

`frontend/src/auth/` has no third-party dependencies:

1. `AuthGate` wraps every route. With no valid token it calls
   `beginLogin`, which stores a random `state` and PKCE verifier in
   `sessionStorage` and redirects to `/oauth2/authorize`.
2. Cognito's hosted pages handle the password, the first-login password
   change, MFA and password reset.
3. Cognito redirects to `/auth/callback?code=…&state=…`. `completeLogin`
   checks `state`, exchanges the code and verifier at `/oauth2/token`, and
   keeps only the ID token, in `sessionStorage`.
4. `http-client.ts` attaches the token to every API call. When the token
   expires, or the API answers 401, the browser goes back through the hosted
   pages. These skip the form while the Cognito session is still valid.
5. **Sign out** clears the token and calls Cognito's `/logout`.

There is no refresh token. The browser never stores anything longer-lived
than a 60-minute ID token.

### Adding more users

```bash
aws cognito-idp admin-create-user --user-pool-id <CognitoUserPoolId> \
  --username teammate@example.com \
  --user-attributes Name=email,Value=teammate@example.com Name=email_verified,Value=true
```

Every user sees everything this deployment has analyzed. There is no
per-user scoping. To keep two groups apart, deploy two stacks.

## `AWS_IAM` mode

Any IAM principal in the deploying account whose policies allow
`execute-api:Invoke` on the API can call it. For example:

```json
{
  "Effect": "Allow",
  "Action": "execute-api:Invoke",
  "Resource": "arn:aws:execute-api:<region>:<account>:<apiId>/<stage>/*"
}
```

Sign requests with SigV4 for service `execute-api`. Tools that can do this
include `awscurl`, the AWS SDKs' signers, and Postman's AWS Signature auth.

## Local development

`sam local start-api` doesn't enforce Cognito or IAM authorizers, so run the
frontend with `VITE_AUTH_MODE=none` against it. Never point a `none` build at
a deployed API. It won't work, because the API still requires auth.

## Out of scope

- Multi-tenancy: per-user or per-group restrictions on which accounts or
  analyses a caller can see.
- API keys and usage plans. A key shipped in a browser bundle isn't a secret.
  Add a usage plan later if you need throttling.
- WAF. Worth adding in front of a deployment that's reachable from the
  internet, but it isn't provisioned here.
