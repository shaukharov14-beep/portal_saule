import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['postgres'],
  // Загрузка файлов контрагента (до 4 МБ) идёт через server actions; по умолчанию предел 1 МБ.
  experimental: { serverActions: { bodySizeLimit: '4.5mb' } },
};

export default nextConfig;
