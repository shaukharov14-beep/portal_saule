import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['postgres'],
  // Загрузка файлов контрагента (до 4 МБ) идёт через server actions; по умолчанию предел 1 МБ.
  experimental: { serverActions: { bodySizeLimit: '4.5mb' } },
  // Старые адреса разделов: «Баланс» и «Документы» объединены в «Финансы».
  async redirects() {
    return [
      { source: '/balance', destination: '/finance', permanent: true },
      { source: '/documents', destination: '/finance/documents', permanent: true },
    ];
  },
};

export default nextConfig;
