import { FormEvent, useState } from 'react';

export function AccountBar({ value, onSubmit }: { value: string; onSubmit: (accountId: string) => void }) {
  const [accountId, setAccountId] = useState(value);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onSubmit(accountId.trim());
  }

  return (
    <form className="account-region-bar" onSubmit={handleSubmit} aria-label="Account">
      <label className="account-region-bar__field">
        <span>AWS Account ID</span>
        <input
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          placeholder="123456789012"
          pattern="\d{12}"
          maxLength={12}
          required
        />
      </label>
      <button type="submit">Load latest analysis</button>
    </form>
  );
}
