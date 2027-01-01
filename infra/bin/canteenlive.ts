#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { CanteenLiveStack } from '../lib/canteenlive-stack';
const app = new cdk.App();
new CanteenLiveStack(app, 'CanteenLiveStack', { env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION } });
