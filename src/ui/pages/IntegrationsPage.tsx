import { useState } from 'react'
import { Link } from 'react-router-dom'
import { IDEARK_SYSTEMS } from '../../contracts/ideark'
import { useStudio } from '../../studio/Studio'
import { Field, Notice } from '../kit'
import { useTitle } from '../useTitle'

export function IntegrationsPage() {
  useTitle('Integraciones')
  const { api } = useStudio()
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [createdId, setCreatedId] = useState<string | null>(null)

  return (
    <div className="page narrow">
      <p className="eyebrow">Contratos preparados</p>
      <h1 className="title">Ideark, sin conectar</h1>
      <p className="lead">Studio produce. No duplica clientes, catálogo ni contabilidad. Los identificadores se pueden reservar en cada proyecto, pero ninguna llamada sale de este ordenador.</p>
      <section className="stack">
        <h2>Entrega local de Comercial</h2>
        <p>Si Comercial exporta el archivo del contrato 0.1.0, Studio crea o actualiza el proyecto por el UUID, sin reteclear el briefing. El archivo se queda en este navegador.</p>
        <Field label="Archivo de entrega" hint="Usa solo datos ficticios. Un teléfono o un correo hacen que se rechace.">
          <input
            type="file"
            accept="application/json,.json"
            onChange={async (event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              setCreatedId(null)
              if (!file) return
              const raw = await file.text()
              const result = api.importComercialHandoff(raw)
              if (!result.ok) {
                setError(result.reason)
                setMessage(null)
                return
              }
              setError(null)
              setCreatedId(result.project.id)
              setMessage(
                result.cancelled
                  ? `Cancelación de Comercial anotada en ${result.project.code}. El proyecto se conserva.`
                  : result.created
                    ? `Proyecto ${result.project.code} creado desde Comercial.`
                    : `Proyecto ${result.project.code} actualizado con la revisión nueva.`,
              )
            }}
          />
        </Field>
        {error ? <Notice tone="bad">{error}</Notice> : null}
        {message ? <Notice>{message}</Notice> : null}
        {createdId ? <p><Link to={`/proyectos/${createdId}`}>Abrir el proyecto</Link></p> : null}
      </section>
      <div className="library">
        {IDEARK_SYSTEMS.map((system) => (
          <article key={system.id}>
            <h2>{system.label}</h2>
            <p>{system.responsibility}</p>
            <p className="code">{system.system}</p>
            <p>
              {system.id === 'comercial'
                ? 'Estado: lectura local del archivo 0.1.0. No hay llamada de red.'
                : 'Estado: no conectado. Falta el contrato oficial.'}
            </p>
          </article>
        ))}
      </div>
      <p className="footnote">ComeCerca tampoco está conectado. La plantilla de restaurante solo deja el hueco preparado.</p>
    </div>
  )
}

export function NotFoundPage() {
  useTitle('No encontrado')
  return (
    <div className="page">
      <h1 className="title">Esta página no está</h1>
      <p className="lead">El enlace no corresponde a una pantalla de Studio.</p>
    </div>
  )
}
