import React from 'react'
import ReactDOM from 'react-dom/client'

import App from './App'
import StudioVersion from './StudioVersion'

import './styles.css'

ReactDOM.createRoot(
  document.getElementById('root')!
).render(
  <React.StrictMode>
    <App />
    <StudioVersion />
  </React.StrictMode>,
)
