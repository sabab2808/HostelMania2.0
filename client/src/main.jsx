import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider, CartProvider, LocaleProvider } from './contexts.jsx';
import './styles.css';

class AppErrorBoundary extends React.Component {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    console.error('The page could not be rendered:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return <main className="page-shell page-shell-soft"><section className="section-wrap payment-result">
        <span className="eyebrow">HOSTELMANIA</span>
        <h1>This page hit a problem.</h1>
        <p>Your page is still available. Reload it to try again.</p>
        <button className="button button-primary" onClick={() => window.location.reload()}>Reload page</button>
      </section></main>;
    }
    return this.props.children;
  }
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(error => {
      console.error('HostelMania offline support could not be enabled:', error);
    });
  });
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <BrowserRouter>
        <LocaleProvider>
          <AuthProvider>
            <CartProvider>
              <App />
            </CartProvider>
          </AuthProvider>
        </LocaleProvider>
      </BrowserRouter>
    </AppErrorBoundary>
  </React.StrictMode>
);
