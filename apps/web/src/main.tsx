import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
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
import { AiCosts } from './pages/ai-costs';
import { ErrorPage, NotFound } from './pages/error-page';
import { TooltipProvider } from './components';
import { Login } from './pages/login';
import { AuthProvider, ProtectedRoute } from './auth';
import { ToastProvider } from './toast';
import { ThemeProvider } from './theme';
import './index.css';

const router = createBrowserRouter([
  { path: '/login', element: <Login/>, errorElement: <ErrorPage/> },
  { element: <ProtectedRoute><Shell/></ProtectedRoute>, errorElement: <ErrorPage/>, children: [
  { path: '/', element: <Overview/> }, { path: '/playground', element: <Playground/> }, { path: '/conversations', element: <Conversations/> }, { path: '/conversations/:id', element: <ConversationDetail/> },{ path: '/reporting', element: <Reporting/> }, { path: '/knowledge', element: <Knowledge/> }, { path: '/rules', element: <Rules/> }, { path: '/department', element: <DepartmentPage/> }, { path: '/label-corrections', element: <LabelCorrections/> },
  { path: '/usage', element: <AiCosts/> },
  { path: '/settings', element: <SettingsPage/> },
  { path: '*', element: <NotFound/> },
] },
]);
const client = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15_000 } } });
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><ThemeProvider><TooltipProvider><QueryClientProvider client={client}><ToastProvider><AuthProvider><RouterProvider router={router}/></AuthProvider></ToastProvider></QueryClientProvider></TooltipProvider></ThemeProvider></React.StrictMode>);
