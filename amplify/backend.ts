import { defineBackend } from '@aws-amplify/backend';
import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { LambdaIntegration, RestApi, Cors } from 'aws-cdk-lib/aws-apigateway';
import { canteenApi } from './functions/canteen-api/resource.js';

const backend = defineBackend({ canteenApi });
const stack = backend.createStack('canteen-api-stack');

const table = new dynamodb.Table(stack, 'CanteenState', {
  partitionKey: { name: 'id', type: dynamodb.AttributeType.STRING },
  billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
  encryption: dynamodb.TableEncryption.AWS_MANAGED,
  pointInTimeRecovery: true,
  removalPolicy: RemovalPolicy.RETAIN
});
table.grantReadWriteData(backend.canteenApi.resources.lambda);
const lambdaResource = backend.canteenApi.resources.lambda.node.defaultChild as lambda.CfnFunction;
lambdaResource.addPropertyOverride('Environment.Variables.TABLE_NAME', table.tableName);

const api = new RestApi(stack, 'CanteenRestApi', {
  restApiName: 'canteenlive-api',
  deployOptions: { stageName: 'prod', tracingEnabled: true },
  defaultCorsPreflightOptions: {
    allowOrigins: Cors.ALL_ORIGINS,
    allowMethods: Cors.ALL_METHODS,
    allowHeaders: ['Content-Type', 'X-Staff-Pin', 'Idempotency-Key']
  },
  cloudWatchRole: true,
  deploy: true
});
const integration = new LambdaIntegration(backend.canteenApi.resources.lambda, { timeout: Duration.seconds(29) });
api.root.addResource('api').addProxy({ anyMethod: true, defaultIntegration: integration });

backend.addOutput({
  custom: {
    API_URL: api.url,
    API_NAME: api.restApiName
  }
});
