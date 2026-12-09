import { provisionCompressedAir } from './compressed-air-migration';
await provisionCompressedAir();
console.log(JSON.stringify({ event: 'compressed-air.provisioned' }));
