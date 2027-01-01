import { createRoot } from 'react-dom/client'
import '@fontsource-variable/instrument-sans'
import './styles.css'
import { App } from './App.tsx'
import { LocalStore } from './local.ts'

const root = createRoot(document.getElementById('root')!)
LocalStore.open().then(
  async (store) => {
    // Demande au navigateur de ne pas effacer les notes s'il manque de place.
    void navigator.storage?.persist?.()
    root.render(<App store={store} savedToken={(await store.meta<string>('token')) ?? null} />)
  },
  (err: unknown) => root.render(<main className="gate"><h1>Seedmancer</h1><p role="alert">Ce navigateur refuse l'enregistrement local, indispensable pour ne rien perdre. Quittez la navigation privée, puis rechargez. ({String(err)})</p></main>),
)
