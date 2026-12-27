import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthGate } from './auth/AuthGate';
import { DashboardPage } from './pages/DashboardPage';
import { FunctionDetailPage } from './pages/FunctionDetailPage';
import { GraphPage } from './pages/GraphPage';

export function App() {
  return (
    <BrowserRouter>
      <AuthGate>
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/analysis/:analysisId/functions/:functionArn" element={<FunctionDetailPage />} />
          <Route path="/analysis/:analysisId/graph" element={<GraphPage />} />
        </Routes>
      </AuthGate>
    </BrowserRouter>
  );
}
