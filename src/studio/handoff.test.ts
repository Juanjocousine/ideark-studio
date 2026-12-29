import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { buildProjectZip } from '../site/zip'
import { createStudioStore, type KeyValueStorage } from './store'
import { cancelledHandoffFromFile, classifyHandoff, parseHandoffFile, studioDraftFromHandoff, validateStudioHandoff } from './handoff'

const here = dirname(fileURLToPath(import.meta.url))
const alta = JSON.parse(readFileSync(resolve(here, '../fixtures/alta-ficticia.json'), 'utf8'))
const cancelacion = JSON.parse(readFileSync(resolve(here, '../fixtures/cancelacion-ficticia.json'), 'utf8'))

function memory(): KeyValueStorage {
  const data = new Map<string, string>()
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  }
}

describe('entrega Comercial a Studio', () => {
  it('acepta el alta ficticia del contrato 0.1.0', () => {
    expect(validateStudioHandoff(alta)).toEqual({ ok: true })
  })

  it('convierte el alta en un borrador sin datos de contacto', () => {
    const result = studioDraftFromHandoff(alta)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.draft).toMatchObject({
      name: 'Web ficticia Delta',
      client: 'Cliente ganado en Comercial',
      status: 'nuevo',
      templateId: 'restaurante',
      sector: 'Restauración',
      dueDate: '2026-12-20',
      demo: false,
      owner: '',
      comercialId: '10000000-0000-4000-8000-000000000002',
      revision: 1,
    })
    expect(result.draft.briefing).toContain('Carta digital: Mostrar los platos sintéticos de prueba.')
    expect(result.draft.briefing).toContain('Extra aceptado: Segunda traducción de ejemplo')
    expect(JSON.stringify(result.draft)).not.toMatch(/@|\+34|tel[eé]fono|correo/i)
  })

  it('deja la fecha vacía cuando Comercial no envía entrega', () => {
    const sinFecha = structuredClone(alta)
    sinFecha.project.dates.due = null
    const result = studioDraftFromHandoff(sinFecha)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.draft.dueDate).toBe('')
  })

  it('no convierte una cancelación ni un archivo con contacto', () => {
    expect(studioDraftFromHandoff(cancelacion)).toEqual({
      ok: false,
      reason: 'Studio 1.0 no tiene un estado cancelado. Esta entrega no se convierte en proyecto.',
    })
    const conContacto = structuredClone(alta)
    conContacto.project.requirements[0].description = 'Llamar al +34 600 111 222 o escribir a cliente@ejemplo.es'
    expect(studioDraftFromHandoff(conContacto)).toEqual({
      ok: false,
      reason: 'La entrega no debe incluir datos de contacto.',
    })
  })

  it('crea el proyecto una sola vez y rechaza una revisión que no avanza', async () => {
    const store = createStudioStore({
      storage: memory(),
      now: () => '2026-12-25T18:00:00.000Z',
      id: () => 'hid1',
    })
    const first = store.importComercialHandoff(JSON.stringify(alta))
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.created).toBe(true)
    expect(first.project.external.comercial).toBe('10000000-0000-4000-8000-000000000002')
    expect(first.project.demo).toBe(false)
    expect(first.project.owner).toBe('')
    expect(first.project.templateId).toBe('restaurante')
    expect(first.project.sector).toBe('Restauración')
    expect(first.project.client).toBe('Cliente ganado en Comercial')
    expect(first.project.content.brandName).toBe('Web ficticia Delta')
    expect(first.project.content.logoText).toBe('Web ficticia Delta')
    expect(first.project.content.seoTitle).toContain('Web ficticia Delta')
    expect(first.project.content.seoTitle).not.toContain('Mar de Olivos')
    expect(first.project.content.footerNote).toContain('Web ficticia Delta')
    expect(first.project.content.footerNote).not.toContain('Mar de Olivos')
    expect(first.project.content.about).toContain('Carta digital: Mostrar los platos sintéticos de prueba.')
    expect(first.project.content.hero.subtitle).toContain('Carta digital')
    expect(first.project.content.hero.title).toBe('Web ficticia Delta')
    expect(first.project.content.phone).toBe('')
    expect(first.project.content.email).toBe('')
    expect(first.project.content.whatsapp).toBe('')
    expect(JSON.stringify(first.project.content)).not.toMatch(/Mar de Olivos|Fuego|mardeolivos|600 000 101|Cliente de demostración/i)
    expect(first.project.history.some((event) => event.message.includes('Carta digital'))).toBe(true)
    expect(first.project.history.some((event) => event.message.includes('plantilla Restaurante'))).toBe(true)

    const again = store.importComercialHandoff(JSON.stringify(alta))
    expect(again).toEqual({
      ok: false,
      reason: 'Esta entrega ya está en Studio con la misma revisión o una posterior.',
    })

    const newer = structuredClone(alta)
    newer.revision = 2
    newer.project.title = 'Web ficticia Delta revisada'
    newer.project.status = 'development'
    const updated = store.importComercialHandoff(JSON.stringify(newer))
    expect(updated.ok).toBe(true)
    if (!updated.ok) return
    expect(updated.created).toBe(false)
    expect(updated.project.id).toBe(first.project.id)
    expect(updated.project.name).toBe('Web ficticia Delta revisada')
    expect(updated.project.client).toBe('Cliente ganado en Comercial')
    expect(updated.project.status).toBe('en_produccion')
    expect(updated.project.content.brandName).toBe('Web ficticia Delta revisada')
    expect(updated.project.content.hero.title).toBe('Web ficticia Delta revisada')
    expect(store.getState().projects.filter((project) => project.external.comercial === first.project.external.comercial)).toHaveLength(1)

    const zip = await buildProjectZip({
      name: first.project.name,
      templateId: first.project.templateId,
      content: first.project.content,
    })
    const archive = await JSZip.loadAsync(zip.buffer)
    const html = await archive.file('web-ficticia-delta/index.html')?.async('string')
    expect(html).toContain('Web ficticia Delta')
    expect(html).toContain('Carta digital')
    expect(html).toContain('Mostrar los platos sintéticos de prueba.')
    expect(html).toContain('Ver el briefing')
    expect(html).not.toMatch(/Mar de Olivos|Fuego,|mardeolivos|600 000 101|Cliente de demostración/i)
    expect(html).not.toMatch(/Lo que sale de la cocina|Incluye pan, bebida y café|Esta noche|La sala y el pase|Notas de la sala|Reservar mesa/i)
    expect(html).not.toContain('id="galeria"')
    expect(html).not.toContain('id="testimonios"')
  })

  it('rechaza un archivo ilegible', () => {
    expect(parseHandoffFile('{roto')).toEqual({ ok: false, reason: 'No se ha podido leer el archivo.' })
  })

  it('elige la plantilla por el briefing y deja servicios si no hay pista', () => {
    expect(classifyHandoff('Web de la clínica', ['Horario: Citas de mañana.'])).toEqual({
      templateId: 'clinica',
      sector: 'Salud',
    })
    expect(classifyHandoff('Web ficticia Norte', ['Texto: Presentar el despacho.'])).toEqual({
      templateId: 'servicios',
      sector: 'Servicios profesionales',
    })
    // Palabras sueltas dentro de otras o empates no deben cambiar de plantilla.
    const servicios = { templateId: 'servicios', sector: 'Servicios profesionales' }
    expect(classifyHandoff('Asesoría ficticia', ['Texto: Presentar el despacho. Un saludo.'])).toEqual(servicios)
    expect(classifyHandoff('Tienda ficticia', ['Texto: Productos saludables.'])).toEqual(servicios)
    expect(classifyHandoff('Pastelería ficticia', ['Texto: Tartas de fondant.'])).toEqual(servicios)
    expect(classifyHandoff('Academia ficticia', ['Texto: Clases de cocina.'])).toEqual(servicios)
    expect(classifyHandoff('Mudanzas ficticias', ['Texto: Desmontaje industrial.'])).toEqual(servicios)
    expect(classifyHandoff('Web ficticia', ['Texto: Reforma de cocina y menú del día para operarios.'])).toEqual(servicios)
    expect(classifyHandoff('Web ficticia', ['Texto: Reforma de cocina y baño.']).templateId).toBe('reformas')
    expect(classifyHandoff('Web ficticia', ['Texto: Menú del día y tapas.']).templateId).toBe('restaurante')
    // El plural cuenta como la palabra; «Reformas» no puntúa doble.
    expect(classifyHandoff('Web para dos clínicas dentales', []).templateId).toBe('clinica')
    expect(classifyHandoff('Grupo de restaurantes ficticio', []).templateId).toBe('restaurante')
    expect(classifyHandoff('Cadena de peluquerías ficticia', []).templateId).toBe('belleza')
    expect(classifyHandoff('Electricistas ficticios', []).templateId).toBe('reformas')
    expect(classifyHandoff('Reformas y menú del día', []).templateId).toBe('servicios')
    const clinica = structuredClone(alta)
    clinica.project.title = 'Web ficticia Alba'
    clinica.project.requirements[0].title = 'Citas'
    clinica.project.requirements[0].description = 'Mostrar el horario de la clínica dental.'
    const result = studioDraftFromHandoff(clinica)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.draft.templateId).toBe('clinica')
    expect(result.draft.sector).toBe('Salud')
  })

  it('detecta correos y teléfonos con espacios o guiones, pero no las palabras sueltas', () => {
    const con = (text: string) => {
      const copia = structuredClone(alta)
      copia.project.requirements[0].description = text
      return studioDraftFromHandoff(copia).ok
    }
    expect(con('Llamar al 600 111 222')).toBe(false)
    expect(con('Llamar al 600-11-12-22')).toBe(false)
    expect(con('Llamar al +34 912.345.678')).toBe(false)
    expect(con('Escribir a cliente@ejemplo.es')).toBe(false)
    expect(con('Llamar al +34600111222')).toBe(false)
    expect(con('Llamar al 0034600111222')).toBe(false)
    expect(con('WhatsApp: https://wa.me/34600111222')).toBe(false)
    expect(con('Referencia interna 1234567890')).toBe(true)
    expect(con('Formulario de contacto que envíe un correo al negocio')).toBe(true)
    expect(con('Botón de WhatsApp con el teléfono del local')).toBe(true)
    expect(con('Enlace al perfil @negocio de Instagram')).toBe(true)
    const revisionLarga = structuredClone(alta)
    revisionLarga.revision = 123456789
    expect(studioDraftFromHandoff(revisionLarga).ok).toBe(true)
  })

  it('una revisión nueva no borra el responsable ni la fecha puestos en Studio', () => {
    const store = createStudioStore({ storage: memory(), now: () => '2026-12-25T18:00:00.000Z' })
    const first = store.importComercialHandoff(JSON.stringify(alta))
    if (!first.ok) throw new Error(first.reason)
    store.updateDetails(first.project.id, { owner: 'Persona ficticia', dueDate: '2026-12-22' })
    const newer = structuredClone(alta)
    newer.revision = 2
    newer.project.dates.due = null
    const updated = store.importComercialHandoff(JSON.stringify(newer))
    if (!updated.ok) throw new Error(updated.reason)
    expect(updated.project.owner).toBe('Persona ficticia')
    expect(updated.project.dueDate).toBe('2026-12-22')
    expect(updated.project.handoffDeliveryId).toBe(newer.deliveryId)
  })

  it('la copia no hereda el UUID de Comercial y el UUID no distingue mayúsculas', () => {
    const store = createStudioStore({ storage: memory(), now: () => '2026-12-25T18:00:00.000Z' })
    const first = store.importComercialHandoff(JSON.stringify(alta))
    if (!first.ok) throw new Error(first.reason)
    expect(first.project.handoffDeliveryId).toBe(alta.deliveryId)

    const copy = store.duplicateProject(first.project.id)
    expect(copy?.external.comercial).toBe('')
    expect(copy?.handoffRevision).toBeUndefined()
    expect(copy?.handoffDeliveryId).toBeUndefined()

    const newer = structuredClone(alta)
    newer.revision = 2
    newer.project.id = String(alta.project.id).toUpperCase()
    newer.deliveryId = '10000000-0000-4000-8000-000000000099'
    const updated = store.importComercialHandoff(JSON.stringify(newer))
    if (!updated.ok) throw new Error(updated.reason)
    expect(updated.created).toBe(false)
    expect(updated.project.id).toBe(first.project.id)
    expect(updated.project.handoffDeliveryId).toBe(newer.deliveryId)
    expect(store.getState().projects.filter((project) => project.external.comercial.toLowerCase() === String(alta.project.id).toLowerCase())).toHaveLength(1)
  })

  it('una cancelación nueva no crea proyecto y una ya importada queda anotada', () => {
    expect(cancelledHandoffFromFile(JSON.stringify(cancelacion)).ok).toBe(true)
    const store = createStudioStore({ storage: memory(), now: () => '2026-12-25T18:00:00.000Z' })
    const before = store.getState().projects.length
    expect(store.importComercialHandoff(JSON.stringify(cancelacion))).toEqual({
      ok: false,
      reason: 'Studio 1.0 no tiene un estado cancelado. Esta entrega no se convierte en proyecto.',
    })
    expect(store.getState().projects).toHaveLength(before)

    const first = store.importComercialHandoff(JSON.stringify(alta))
    if (!first.ok) throw new Error(first.reason)
    const noted = store.importComercialHandoff(JSON.stringify(cancelacion))
    expect(noted.ok).toBe(true)
    if (!noted.ok) return
    expect(noted.created).toBe(false)
    expect(noted.cancelled).toBe(true)
    expect(noted.project.id).toBe(first.project.id)
    expect(noted.project.status).toBe(first.project.status)
    expect(noted.project.handoffRevision).toBe(2)
    expect(noted.project.incidents[0]?.title).toBe('Comercial canceló el proyecto')
    expect(noted.project.history.some((event) => event.message.includes('canceló'))).toBe(true)
    expect(store.getState().projects).toHaveLength(before + 1)

    expect(store.importComercialHandoff(JSON.stringify(cancelacion))).toEqual({
      ok: false,
      reason: 'Esta entrega ya está en Studio con la misma revisión o una posterior.',
    })
  })
})
