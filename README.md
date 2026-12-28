# Screenshot Made Exact

Implement exactly the screenshot and nothing else

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/409c2b2b-2c86-4030-84bd-c4fbbc3fb6df).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

## Google and GitHub sign-in

Social sign-in uses the Express API and the same MongoDB users and HTTP-only session cookies as email/password sign-in. Provider credentials belong only in `server/.env` (copy the names and local callback URLs from `server/.env.example`).

Create a Google OAuth client in Google Cloud Console and a GitHub OAuth App. Register these local callback URLs exactly:

- Google: `http://localhost:4000/api/auth/google/callback`
- GitHub: `http://localhost:4000/api/auth/github/callback`

Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, and `GITHUB_CLIENT_SECRET` in `server/.env`. `APP_URL` controls where Google and GitHub callbacks return the browser; use `http://localhost:8080` for local development and your deployed frontend URL in production. For production, set each callback URL to the matching HTTPS API URL and register that exact URL with the provider. The defaults are derived from `API_PUBLIC_URL`.

Existing accounts are never linked by email alone. Sign in to the existing BgBae account first, then use **Connect** in the account menu to explicitly connect Google or GitHub. Google and GitHub sign-in require a provider-confirmed email; GitHub users without a verified email must verify one with GitHub or use the existing email flow.

## Free image credits

Signed-in users receive 3 free image operations per day, and guests receive 2 image attempts per day. Daily allowances reset at midnight UTC and unused daily uses do not carry over. New accounts receive no signup credit. Existing account balances and transaction history are preserved.
