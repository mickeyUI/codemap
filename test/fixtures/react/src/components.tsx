import React from 'react';

export function Child({ label }: { label?: string }) {
  return <span>{label ?? 'child'}</span>;
}

export const Card = ({ title }: { title: string }) => (
  <section>
    <h1>{title}</h1>
    <Child label={title} />
  </section>
);
