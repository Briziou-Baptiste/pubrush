import type { ParticipantBalance } from "./debt";

export type Balance = ParticipantBalance & { paid_amount: number; debt_amount: number };
export type Expense = {
  id: number; payer_user_id: number; payer_username: string; amount: number;
  description: string | null; beneficiary_user_ids: number[]; created_at: string; is_refund: boolean;
};
export type ExpenseReport = { expenses: Expense[]; balances: Balance[] };
export type PersonalBalance = { barathon_id: number; barathon_name: string; balance: number; status: string };
export const euros = (amount: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(amount);
export const canRecordExpenses = (status: string) => ["started", "completed", "stopped"].includes(status);
export function parseExpenseAmount(input: string): number | null {
  if (!/^\d{1,8}(?:[.,]\d{1,2})?$/.test(input.trim())) return null;
  const amount = Number(input.trim().replace(",", "."));
  return amount > 0 ? amount : null;
}
