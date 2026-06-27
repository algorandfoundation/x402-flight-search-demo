import { useState } from 'react';

export interface ComposerProps {
  /** Called with the trimmed prompt when the form is submitted. */
  onSubmit: (message: string) => void;
  placeholder?: string;
}

export function Composer({ onSubmit, placeholder }: ComposerProps) {
  const [value, setValue] = useState('');

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      return;
    }
    onSubmit(trimmed);
    setValue(''); // clear so follow-up turns start from an empty composer
  }

  return (
    <form className="composer" onSubmit={handleSubmit}>
      <input
        type="text"
        aria-label="Flight search prompt"
        autoComplete="off"
        placeholder={placeholder ?? 'Find me a one-way flight from Denver to Boston…'}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <button className="send" type="submit">
        Search ✈
      </button>
    </form>
  );
}
