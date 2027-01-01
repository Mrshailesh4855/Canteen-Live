import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as efs from 'aws-cdk-lib/aws-efs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as path from 'path';

export class CanteenLiveStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);
    const vpc = new ec2.Vpc(this, 'Vpc', { maxAzs: 2, natGateways: 1 });
    const cluster = new ecs.Cluster(this, 'Cluster', { vpc });
    const fs = new efs.FileSystem(this, 'Data', { vpc, encrypted: true, removalPolicy: cdk.RemovalPolicy.RETAIN, lifecyclePolicy: efs.LifecyclePolicy.AFTER_30_DAYS });
    const task = new ecs.FargateTaskDefinition(this, 'Task', { cpu: 512, memoryLimitMiB: 1024 });
    fs.grantReadWrite(task.taskRole);
    const logGroup = new logs.LogGroup(this, 'Logs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.RETAIN });
    const container = task.addContainer('CanteenLive', {
      image: ecs.ContainerImage.fromAsset(path.join(__dirname, '../..')),
      logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: 'canteenlive' }),
      environment: { NODE_ENV: 'production', PORT: '3000', DB_PATH: '/app/data/db.json', CONFIG_PATH: '/app/data/config.json' }
    });
    container.addPortMappings({ containerPort: 3000 });
    const service = new ecs.FargateService(this, 'Service', { cluster, taskDefinition: task, desiredCount: 1, assignPublicIp: false, minHealthyPercent: 0, maxHealthyPercent: 100 });
    fs.connections.allowDefaultPortFrom(service);
    service.addVolume({ name: 'canteen-data', efsVolumeConfiguration: { fileSystemId: fs.fileSystemId, transitEncryption: 'ENABLED' } });
    container.addMountPoints({ sourceVolume: 'canteen-data', containerPath: '/app/data', readOnly: false });
    const alb = new elbv2.ApplicationLoadBalancer(this, 'LoadBalancer', { vpc, internetFacing: true });
    const listener = alb.addListener('Http', { port: 80, open: true });
    listener.addTargets('Targets', { port: 3000, targets: [service], healthCheck: { path: '/api/health', healthyHttpCodes: '200' } });
    new cdk.CfnOutput(this, 'ApiUrl', { value: `http://${alb.loadBalancerDnsName}`, description: 'Set as Amplify environment variable API_BASE_URL' });
  }
}
