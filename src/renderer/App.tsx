import { MemoryRouter as Router, Routes, Route } from 'react-router-dom';
import './App.css';
import UserLookup from './components/UserLookup';

export default function App() {
  return (
    <Router>
      <Routes>
        <Route path="/" element={<UserLookup />} />
      </Routes>
    </Router>
  );
}
