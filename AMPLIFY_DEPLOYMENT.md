# CanteenLive on AWS Amplify

This is an Amplify Gen 2 full-stack deployment. Amplify Hosting serves the futuristic frontend and the Amplify backend provisions the API Gateway REST API, Lambda function, and encrypted DynamoDB state table from the same GitHub branch. The browser keeps the existing `/api/...` contract; cloud live updates use six-second polling because API Gateway REST does not keep an SSE connection open.

## Deploy from GitHub

1. Push the contents of this `canteen-live` folder to a GitHub repository. The repository root must contain `amplify.yml`, `amplify/backend.ts`, `public/`, and `server.js`.
2. In Amplify Hosting, choose **New app → Host web app**, connect GitHub, select the repository and `main` branch, and keep the detected build specification.
3. In the Amplify app **App settings → Build settings → Service role**, use a role with the `AmplifyBackendDeployFullAccess` managed policy. The build deploys the backend and then generates `amplify_outputs.json`.
4. Save and deploy. The `amplify.yml` file runs `npm install`, deploys the branch backend, generates the API output, and writes the generated API URL into `public/runtime-config.js`.
5. Open the deployed Amplify URL and complete first-run setup. Choose a strong staff PIN and optionally load the default menu.

## What is provisioned

- Amplify Hosting / CloudFront for the frontend
- API Gateway REST API under `/api/*`
- Node.js 20 Lambda function for the canteen API
- DynamoDB table with on-demand billing, encryption, and point-in-time recovery
- CORS and secure staff cookie handling for the Amplify domain

## Required AWS permissions

The Amplify build role must be allowed to deploy the backend. The easiest setup is the AWS managed `AmplifyBackendDeployFullAccess` policy on the Amplify service role. AWS account billing and service quotas still apply.

## Local development

`runtime-config.js` starts with an empty API base, so `npm start` continues to use the local Node server and local JSON files. Run `npm test` for the local API smoke test. Cloud data is stored in DynamoDB and is not copied into `data/`.

## Important operations

The browser sends staff requests with `credentials: include`; the Lambda API returns a `SameSite=None; Secure` staff cookie. Keep the Amplify site on HTTPS. To change the cloud app, push a commit to the connected branch and Amplify redeploys the frontend and backend together.
