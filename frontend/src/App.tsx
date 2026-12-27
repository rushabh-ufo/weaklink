import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { DashboardPage } from './pages/DashboardPage';
import { FunctionDetailPage } from './pages/FunctionDetailPage';
import { GraphPage } from './pages/GraphPage';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/analysis/:analysisId/functions/:functionArn" element={<FunctionDetailPage />} />
        <Route path="/analysis/:analysisId/graph" element={<GraphPage />} />
      </Routes>
    </BrowserRouter>
  );
}
