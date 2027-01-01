import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './styles.css';
import App from './App';

const root = document.getElementById('root');
if (!root) {
  throw new Error('CodeMap webview root element is missing.');
}
createRoot(root).render(<ReactFlowProvider><App /></ReactFlowProvider>);
