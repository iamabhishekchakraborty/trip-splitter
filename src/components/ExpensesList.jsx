/**
 * Expense history: one card per expense (settlements styled
 * distinctly - money-with-wings icon, "Settlement" chip - per
 * `expense.is_settlement`), each with an inline edit form and delete.
 *
 * The edit form shares its two-effect split-recalculation pattern with
 * `ExpenseForm.jsx` (load the record into form state, then keep
 * `manualSplits` in sync as `amount`/`splitType`/`selectedMemberIds`
 * change) - with a deliberately different sync rule when editing a
 * settlement (`editingIsSettlement`): a settlement always has exactly
 * one fixed recipient and no participant list, so instead of running
 * `buildEqualSplits`/the multi-member manual-recompute path, the
 * single existing split's amount is kept directly in sync with the
 * `amount` field (no division, so no rounding drift). This both fixes
 * the original bug (editing an unrelated field like the date used to
 * reintroduce floating-point drift, e.g. 8480.77 -> 8480.7699999...,
 * which failed `App.jsx`'s "split total must match amount" check) and
 * makes editing a settlement's amount work correctly, which the
 * original fix did not support.
 *
 * To keep the UI honest about what editing a settlement can and can't
 * change, the Split type selector and participant checkboxes are not
 * rendered at all while `editingIsSettlement` is true (replaced with a
 * short explanatory note) - both would otherwise let a save discard
 * the settlement's fixed recipient (checkboxes) or, worse, silently
 * re-split the amount across multiple members via `buildEqualSplits`
 * (switching Split type to "equal"). `editingIsSettlement` itself is
 * seeded from `expense.is_settlement` when editing starts and passed
 * straight back through on save - there is no control anywhere in
 * this form that changes whether an expense is a settlement.
 */

import { useEffect, useState } from 'react';
import { useExpenseValidation } from './useExpenseValidation';
import { buildEqualSplits } from '../lib/balances';

/** Formats a full timestamp (e.g. `created_at`/`updated_at`) for display, or `'Unknown time'` for a falsy/unparseable value. */
function formatLoggedAt(value) {
  if (!value) return 'Unknown time';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown time';

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(date);
}

/** Formats a date-only value (`expense_date`) for display. Appends `T00:00:00` before parsing so the date is interpreted in the local timezone rather than as UTC midnight (which could otherwise display as the previous day in timezones behind UTC). `'Unknown date'` for a falsy/unparseable value. */
function formatExpenseDate(value) {
  if (!value) return 'Unknown date';

  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return 'Unknown date';

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium'
  }).format(date);
}

/**
 * @param {Object} props
 * @param {Array<Object>} props.expenses - Newest-first (by the sort order `App.jsx`/`lib/localStore.js` already applied). Each needs `splits` already attached.
 * @param {Array<{id: string, name: string}>} props.members - All trip members, for the "Paid by" / participant selectors in the edit form (distinct from `memberMap`, which is for display).
 * @param {Object<string, string>} props.memberMap - `member_id -> name` lookup, used to render "Paid by X" and each split chip without re-scanning `members`.
 * @param {Function} props.canManageExpense - Checks creator or administrator access for this expense.
 * @param {(expenseId: string, payload: Object) => Promise<boolean>} props.onEditExpense - Resolves `true` on success (closes the edit form) or `false` on failure (leaves it open so the user can retry).
 * @param {(expenseId: string) => void} props.onDeleteExpense - Called when Delete is clicked. This component asks for no confirmation itself; `App.jsx`'s `handleDeleteExpense` shows the confirmation dialog before anything is deleted.
 */
export default function ExpensesList({
  expenses,
  members,
  memberMap,
  canManageExpense,
  saving,
  onEditExpense,
  onDeleteExpense
}) {
  const [editingExpenseId, setEditingExpenseId] = useState('');
  const [editingIsSettlement, setEditingIsSettlement] = useState(false);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [expenseDate, setExpenseDate] = useState('');
  const [paidBy, setPaidBy] = useState('');
  const [splitType, setSplitType] = useState('equal');
  const [selectedMemberIds, setSelectedMemberIds] = useState([]);
  const [manualSplits, setManualSplits] = useState([]);
  const validation = useExpenseValidation({
    description, amount, expenseDate, paidBy, members, selectedMemberIds, splitType, manualSplits, editingIsSettlement
  });

  useEffect(() => {
    if (!editingExpenseId) return;

    const expense = expenses.find((item) => item.id === editingExpenseId);
    if (!expense) {
      cancelEditing();
      return;
    }

    setDescription(expense.description);
    setAmount(String(expense.amount));
    setExpenseDate(expense.expense_date);
    setPaidBy(expense.paid_by);
    setSplitType(expense.split_type);
    setEditingIsSettlement(Boolean(expense.is_settlement));
    const splitMemberIds = expense.splits.map((split) => split.member_id);
    setSelectedMemberIds(splitMemberIds);
    setManualSplits(expense.splits.map((split) => ({
      member_id: split.member_id,
      share_amount: split.share_amount
    })));
  }, [editingExpenseId, expenses]);

  useEffect(() => {
    if (!editingExpenseId) return;

    if (editingIsSettlement) {
      // A settlement has exactly one fixed recipient (whoever the
      // original split named) and no participant picker applies to it.
      // Keep that single split's amount in sync with the amount field
      // directly (no division, so no rounding drift) - this makes
      // editing a settlement's amount work correctly, while editing
      // anything else (date, description) leaves the split
      // numerically untouched, same as before.
      setManualSplits((current) => {
        const recipientId = current[0]?.member_id;
        return recipientId ? [{ member_id: recipientId, share_amount: amount }] : current;
      });
      return;
    }

    if (splitType === 'equal') {
      setManualSplits(buildEqualSplits(selectedMemberIds, amount));
      return;
    }
    setManualSplits((current) => selectedMemberIds.map((id) => {
      const existing = current.find((item) => item.member_id === id);
      return existing || { member_id: id, share_amount: '' };
    }));
  }, [amount, editingExpenseId, editingIsSettlement, selectedMemberIds, splitType]);

  /** Resets every edit-form field and exits edit mode. Called directly on Cancel, and also from the load-expense effect below if the expense being edited disappears from `expenses` (e.g. it was deleted in another tab/session). */
  function cancelEditing() {
    setEditingExpenseId('');
    setDescription('');
    setAmount('');
    setExpenseDate('');
    setPaidBy('');
    setSplitType('equal');
    setEditingIsSettlement(false);
    setSelectedMemberIds([]);
    setManualSplits([]);
    validation.reset();
  }

  /** Enters edit mode for one expense; the effect above then populates the form fields from it. */
  function startEditing(expense) {
    setEditingExpenseId(expense.id);
    validation.reset();
  }

  /** Adds `memberId` to `selectedMemberIds`, or removes it if already selected, while editing. Only reachable for regular expenses - the participant checkboxes are not rendered when editing a settlement. */
  function toggleSplitMember(memberId) {
    setSelectedMemberIds((current) => (
      current.includes(memberId)
        ? current.filter((id) => id !== memberId)
        : [...current, memberId]
    ));
  }

  /** Stores one member's manual share while editing, keeping the raw input string as typed (it is converted with `Number(...)` on save) and touching only that member's `manualSplits` entry. Not used for settlements, whose single split follows the amount field instead. */
  function updateManualShare(memberId, value) {
    setManualSplits((current) => current.map((item) => (
      item.member_id === memberId ? { ...item, share_amount: value } : item
    )));
  }

  async function handleSaveEdit(e) {
    if (!validation.validate(e)) return;

    const original = expenses.find(item => item.id === editingExpenseId);
    const sameAllocation = original?.split_type === 'equal' && Number(amount) === Number(original.amount)
      && selectedMemberIds.length === original.splits.length
      && original.splits.every(split => selectedMemberIds.includes(split.member_id));
    let splits = manualSplits.map(item => ({ ...item, share_amount: Number(item.share_amount || 0) }));
    if (splitType === 'equal') {
      splits = sameAllocation ? original.splits : buildEqualSplits(selectedMemberIds, amount);
    }

    const didSave = await onEditExpense(editingExpenseId, {
      description: description.trim(),
      amount: Number(amount),
      expense_date: expenseDate,
      paid_by: paidBy,
      split_type: splitType,
      is_settlement: editingIsSettlement,
      splits
    });

    if (didSave) cancelEditing();
  }

  return (
    <section className="card stack">
      <div>
        <p className="eyebrow">History</p>
        <h2>Expenses</h2>
      </div>
      <div className="stack compact">
        {expenses.length ? expenses.map((expense) => (
          <article className={`expense-item${expense.is_settlement ? ' settlement-item' : ''}`} key={expense.id}>
            <div className="row between wrap-gap">
              <div className="stack mini">
                <strong>
                  {expense.is_settlement ? '\ud83d\udcb8 ' : ''}{expense.description}
                  {expense.is_settlement ? <span className="chip subtle settlement-chip">Settlement</span> : null}
                </strong>
                <p className="muted">
                  Paid by {memberMap[expense.paid_by] || 'Unknown'} - {expense.is_settlement ? 'Settlement payment' : expense.split_type}
                </p>
                <p className="muted">Expense date {formatExpenseDate(expense.expense_date)}</p>
                <p className="muted">Logged {formatLoggedAt(expense.created_at)}</p>
                {expense.updated_at && expense.updated_at !== expense.created_at ? (
                  <p className="muted">Updated {formatLoggedAt(expense.updated_at)}</p>
                ) : null}
              </div>
              <div className="stack mini align-end-text">
                <strong>INR {Number(expense.amount).toFixed(2)}</strong>
                {canManageExpense(expense) ? (
                  <div className="row wrap-gap">
                    <button className="secondary-button small" type="button" onClick={() => startEditing(expense)}>
                      Edit
                    </button>
                    <button
                      className="danger-button small"
                      type="button"
                      onClick={() => onDeleteExpense(expense.id)}
                    >
                      Delete
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
            <div className="chip-row">
              {expense.splits.map((split, index) => (
                <span className="chip subtle" key={index}>
                  {memberMap[split.member_id]}: INR {Number(split.share_amount).toFixed(2)}
                </span>
              ))}
            </div>
            {editingExpenseId === expense.id ? (
              <form noValidate className="stack subdued-panel" onSubmit={handleSaveEdit}>
                <div className="split-grid two">
                  <label>
                    <span>Description</span>
                    <input aria-label="Description" {...validation.field('description')} value={description} onChange={(e) => setDescription(e.target.value)} />
                    {validation.message('description')}
                  </label>
                  <label>
                    <span>Amount</span>
                    <input type="number" step="0.01" aria-label="Amount" {...validation.field('amount')} value={amount} onChange={(e) => setAmount(e.target.value)} />
                    {validation.message('amount')}
                  </label>
                </div>
                <div className="split-grid two">
                  <label>
                    <span>Expense date</span>
                    <input type="date" aria-label="Expense date" {...validation.field('date')} value={expenseDate} onChange={(e) => setExpenseDate(e.target.value)} />
                    {validation.message('date')}
                  </label>
                  <label>
                    <span>Paid by</span>
                    <select disabled={editingIsSettlement} aria-label="Paid by" {...validation.field('payer')} value={paidBy} onChange={(e) => setPaidBy(e.target.value)}>
                      {members.filter(m => m.active !== false || m.id === expense.paid_by).map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.name}
                        </option>
                      ))}
                    </select>
                    {validation.message('payer')}
                  </label>
                </div>
                {editingIsSettlement ? (
                  <p className="muted">
                    This is a settlement payment to {memberMap[manualSplits[0]?.member_id] || 'the recipient'} for the full amount.
                    Its split type and participants are fixed - to change who is involved, delete this entry and record a new settlement instead.
                  </p>
                ) : (
                  <>
                    <label>
                      <span>Split type</span>
                      <select value={splitType} onChange={(e) => setSplitType(e.target.value)}>
                        <option value="equal">Equal</option>
                        <option value="manual">Manual</option>
                      </select>
                    </label>
                    <div className="check-grid">
                      {members.filter(m => m.active !== false || expense.splits.some(s => s.member_id === m.id)).map((member) => (
                        <label className="check-option" key={member.id}>
                          <input
                            type="checkbox" {...validation.field('participants')}
                            checked={selectedMemberIds.includes(member.id)}
                            onChange={() => toggleSplitMember(member.id)}
                          />
                          <span>{member.name}</span>
                        </label>
                      ))}
                    </div>
                    {validation.message('participants')}
                    {splitType === 'manual' ? (
                      <div className="stack compact">
                        {selectedMemberIds.map((memberId) => {
                          const split = manualSplits.find((item) => item.member_id === memberId);
                          return (
                            <label key={memberId}>
                              <span>{memberMap[memberId] || 'Unknown'}</span>
                              <input
                                type="number"
                                step="0.01"
                                {...validation.field('share-' + memberId)} value={split?.share_amount ?? ''}
                                onChange={(e) => updateManualShare(memberId, e.target.value)}
                              />
                              {validation.message('share-' + memberId)}
                            </label>
                          );
                        })}
                      </div>
                    ) : null}
                  </>
                )}
                {validation.message('total')}
                <div className="row wrap-gap">
                  <button type="submit" disabled={saving}>Save changes</button>
                  <button type="button" className="secondary-button" onClick={cancelEditing}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : null}
          </article>
        )) : <p className="muted">No expenses yet. Add the first shared spend.</p>}
      </div>
    </section>
  );
}