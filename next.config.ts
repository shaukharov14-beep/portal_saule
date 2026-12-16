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
      // «Рейтинг кандидатов» убран: оценка считается по анкете в карточке, веса — во вкладке CRM.
      { source: '/manager/sales/candidates/settings', destination: '/manager/sales/scoring', permanent: true },
      { source: '/manager/sales/candidates', destination: '/manager/sales', permanent: true },
    ];
  },
};

export default nextConfig;
