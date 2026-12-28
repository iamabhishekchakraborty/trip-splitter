import { useId, useLayoutEffect, useRef, useState } from 'react';
import { expenseFieldErrors } from '../lib/balances';

export function useExpenseValidation(draft) {
  const prefix = useId();
  const [attempt, setAttempt] = useState(0);
  const form = useRef(null);
  const errors = attempt ? expenseFieldErrors(draft) : {};

  // Focus once per rejected submit, after React links the messages to the fields.
  useLayoutEffect(() => {
    if (attempt) form.current?.querySelector('[aria-invalid="true"]:enabled')?.focus();
  }, [attempt]);

  function validate(event) {
    event.preventDefault();
    if (Object.keys(expenseFieldErrors(draft)).length) {
      form.current = event.currentTarget;
      setAttempt(n => n + 1);
      return false;
    }
    setAttempt(0);
    return true;
  }

  function field(name) {
    const error = name.startsWith('share-') && errors.total ? 'total' : name;
    if (!errors[error]) return {};
    return { 'aria-invalid': true, 'aria-describedby': prefix + error };
  }

  function message(name) {
    return errors[name] && (
      <small className="form-error" id={prefix + name} role="alert">{errors[name]}</small>
    );
  }

  return { validate, field, message, reset: () => setAttempt(0) };
}
