import React from 'react';
import { Child } from './components';
import { Card } from './components';

export function App() {
  return (
    <main>
      <Child label="hello" />
      <Card title="CodeMap" />
    </main>
  );
}
