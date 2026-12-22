'use client';

import { useEffect, useState } from 'react';
import { FOOD_SEGMENTS, segmentKey } from '@delivery360/shared';
import { api } from '@/lib/api';
import { Combobox } from './combobox';

/** Ramo do restaurante: busca enquanto digita e aceita cadastrar um ramo que não está na lista. */
export function SegmentField({ id, value, onChange, placeholder = 'Ramo (pizzaria, marmitaria...)' }: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const [options, setOptions] = useState<string[]>([...FOOD_SEGMENTS]);
  useEffect(() => {
    // Sem resposta, segue com a lista padrão.
    void api<string[]>('/sales/segments').then(setOptions).catch(() => undefined);
  }, []);
  const key = segmentKey(value);
  const isNew = key.length > 0 && !options.some((o) => segmentKey(o) === key);

  return (
    <div>
      <Combobox id={id} value={value} onChange={onChange} options={options} placeholder={placeholder} />
      {isNew && <p className="mt-1 text-xs text-zinc-500">Fora da lista: “{value.trim()}” será cadastrado como ramo novo ao salvar.</p>}
    </div>
  );
}
