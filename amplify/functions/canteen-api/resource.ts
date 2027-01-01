import { defineFunction } from '@aws-amplify/backend';

export const canteenApi = defineFunction({
  name: 'canteen-api',
  entry: './handler.ts',
  runtime: 20,
  timeoutSeconds: 29,
  memoryMB: 1024
});
