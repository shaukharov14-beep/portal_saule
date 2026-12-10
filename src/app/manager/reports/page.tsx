import { requireManager } from '@/lib/auth';

/** Отчёты — этап 6 (sell-out и аналитика). Пока заглушка с планом. */
export default async function ManagerReportsPage() {
  await requireManager();
  const planned = [
    ['Продажи по контрагентам', 'Заказы и отгрузки за период, сравнение с прошлым периодом.'],
    ['Продажи по SKU', 'Какие позиции растут и падают, доля в выручке.'],
    ['Sell-out дистрибьюторов', 'Продажи дистрибьюторов в розницу по загруженным отчётам.'],
    ['Эффективность скидок', 'Объём по соглашениям о скидках против периода без скидки.'],
    ['Дебиторка и платёжная дисциплина', 'Просрочка по контрагентам в динамике.'],
  ];
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Отчёты</h1><p className="muted" style={{ margin: 0 }}>Раздел в разработке (этап 6: sell-out и аналитика).</p></div></div>
      <section className="card flush">
        <h2>Что здесь будет</h2>
        <div className="table-wrap"><table className="data"><tbody>
          {planned.map(([t, d]) => (
            <tr key={t}><td><strong>{t}</strong><div className="small muted">{d}</div></td><td className="num"><span className="badge">скоро</span></td></tr>
          ))}
        </tbody></table></div>
      </section>
    </div>
  );
}
