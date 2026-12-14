// Старый адрес реестра (CSV) — теперь реестр в .xlsx.
export function GET(req: Request) {
  return Response.redirect(new URL('/manager/contracts/registry.xlsx', req.url), 308);
}
