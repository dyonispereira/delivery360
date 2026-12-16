'use client';

import { use, useMemo } from 'react';
import { api } from '@/lib/api';
import { CourierScreen, type CourierClient } from '../courier-screen';

/** Link secreto do motoboy (continua valendo ao lado do app com CPF e senha). */
export default function EntregadorPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const client = useMemo<CourierClient>(() => {
    const base = `/public/courier/${encodeURIComponent(token)}`;
    return { key: token, call: (path, opts) => api(`${base}${path}`, { ...opts, anonymous: true }) };
  }, [token]);
  return <CourierScreen client={client} />;
}
