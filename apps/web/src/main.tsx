import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { Bot, CircleDollarSign, FileCode2, ScrollText, Users, Wrench } from 'lucide-react';
import { Shell } from './shell';
import { Overview } from './pages/overview';
import { Playground } from './pages/playground';
import { Rules } from './pages/rules';
import { LabelCorrections } from './pages/label-corrections-page';
import { Knowledge } from './pages/knowledge';
import { Conversations } from './pages/conversations';
import { ConversationDetail } from './pages/conversation-detail';
import { Reporting } from './pages/reporting';
import { DepartmentPage } from './pages/department/department-page';
import { SettingsPage } from './pages/settings';
import { Placeholder } from './pages/placeholder';
import { Login } from './pages/login';
import { AuthProvider, ProtectedRoute } from './auth';
import { ToastProvider } from './toast';
import { ThemeProvider } from './theme';
import './index.css';
import { t } from './i18n/t.ts';

const router = createBrowserRouter([
  { path: '/login', element: <Login/> },
  { element: <ProtectedRoute><Shell/></ProtectedRoute>, children: [
  { path: '/', element: <Overview/> }, { path: '/playground', element: <Playground/> }, { path: '/conversations', element: <Conversations/> }, { path: '/conversations/:id', element: <ConversationDetail/> },{ path: '/reporting', element: <Reporting/> }, { path: '/knowledge', element: <Knowledge/> }, { path: '/rules', element: <Rules/> }, { path: '/department', element: <DepartmentPage/> }, { path: '/label-corrections', element: <LabelCorrections/> },
  { path: '/prompts', element: <Placeholder title={t('Prompt policies')} description={t('Versioned, hierarchical response policy management.')} icon={FileCode2}/> },
  { path: '/tools', element: <Placeholder title={t('Tool registry')} description={t('Schema-validated adapters for dynamic business data.')} icon={Wrench}/> },
  { path: '/models', element: <Placeholder title={t('AI models')} description={t('Anthropic chat/classifier models and the OpenRouter embedding model.')} icon={Bot}/> },
  { path: '/handoff', element: <Placeholder title={t('Human handoff')} description={t('Triage queue and controlled human takeover workspace.')} icon={Users}/> },
  { path: '/usage', element: <Placeholder title={t('Usage & costs')} description={t('Token, latency, retrieval, and estimated cost telemetry.')} icon={CircleDollarSign}/> },
  { path: '/logs', element: <Placeholder title={t('Logs')} description={t('PII-aware orchestration and queue execution logs.')} icon={ScrollText}/> },
  { path: '/settings', element: <SettingsPage/> },
] },
]);
const client = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15_000 } } });
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><ThemeProvider><QueryClientProvider client={client}><ToastProvider><AuthProvider><RouterProvider router={router}/></AuthProvider></ToastProvider></QueryClientProvider></ThemeProvider></React.StrictMode>);
