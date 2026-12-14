'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireManager } from '@/lib/auth';
import { db } from '@/lib/db';
import { backWith, safeBack } from '@/lib/portal/context';
import {
  createPortalContract, deleteManualPayment, manualBalance, manualInvoice, manualPayment, manualShipment,
  publishChannelPrices, updatePortalContract,
} from '@/lib/portal/manual';
import { PortalError } from '@/lib/portal/orders';

type Run = (sql: ReturnType<typeof db>, user: Awaited<ReturnType<typeof requireManager>>, form: FormData) => Promise<string>;

async function act(form: FormData, fallback: string, run: Run) {
  const user = await requireManager();
  const back = safeBack(form.get('back'), fallback);
  let ok: string;
  try {
    ok = await run(db(), user, form);
  } catch (e) {
    if (e instanceof PortalError) redirect(backWith(back, 'err', e.message));
    throw e;
  }
  revalidatePath('/', 'layout');
  redirect(backWith(back, 'ok', ok));
}

export async function manualInvoiceAction(form: FormData) {
  await act(form, '/manager/manual', async (sql, u, f) => {
    await manualInvoice(sql, u, f);
    return `Счёт внесён: заказ ${f.get('number')} — «Счёт выставлен», клиент видит счёт.`;
  });
}

export async function manualShipmentAction(form: FormData) {
  await act(form, '/manager/manual', async (sql, u, f) => {
    await manualShipment(sql, u, f);
    return `Отгрузка внесена: заказ ${f.get('number')} — «Отгружен».`;
  });
}

export async function manualPaymentAction(form: FormData) {
  await act(form, '/manager/manual', async (sql, u, f) => {
    await manualPayment(sql, u, f);
    return 'Оплата внесена.';
  });
}

export async function deleteManualPaymentAction(form: FormData) {
  await act(form, '/manager/manual', async (sql, u, f) => {
    await deleteManualPayment(sql, u, f);
    return 'Оплата удалена.';
  });
}

export async function manualBalanceAction(form: FormData) {
  await act(form, '/manager/manual', async (sql, u, f) => {
    await manualBalance(sql, u, f);
    return 'Сальдо обновлено — клиент видит его в «Финансах».';
  });
}

export async function publishChannelPricesAction(form: FormData) {
  await act(form, '/manager/manual/setup', async (sql, u, f) => {
    const r = await publishChannelPrices(sql, u, f);
    return `«${r.name}»: ${r.count} поз. в каталоге${r.missing ? `. Не связаны с товарами 1С и не попали: ${r.missing}` : ''}.`;
  });
}

export async function createPortalContractAction(form: FormData) {
  await act(form, '/manager/manual/setup', async (sql, u, f) => {
    await createPortalContract(sql, u, f);
    return `Договор № ${f.get('number')} заведён — клиент видит каталог по нему.`;
  });
}

export async function updatePortalContractAction(form: FormData) {
  await act(form, '/manager/manual/setup', async (sql, u, f) => {
    await updatePortalContract(sql, u, f);
    return f.get('close') === '1' ? 'Договор закрыт.' : 'Условия договора сохранены.';
  });
}

export async function closePortalContractAction(form: FormData) {
  form.set('close', '1');
  await updatePortalContractAction(form);
}
