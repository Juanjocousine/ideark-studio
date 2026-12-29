/**
 * Recibe una entrega Comercial → Studio 0.1.0 y la convierte en un proyecto local.
 *
 * El vínculo es el UUID del proyecto en Comercial, no el nombre. No se copian
 * teléfonos, correos ni importes. Studio no llama a ningún servicio.
 */

import { getTemplate } from '../site/registry'
import type { SiteContent, TemplateId } from '../site/model'
import type { ProjectStatus } from './types'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const STATUSES = ['pending', 'information', 'development', 'review', 'delivered', 'maintenance', 'cancelled'] as const
const EXTRA_STATUSES = ['requested', 'accepted', 'cancelled'] as const
const PACK_KEYS = ['contract', 'version', 'source', 'deliveryId', 'revision', 'emittedAt', 'project'] as const
const PROJECT_KEYS = ['id', 'saleId', 'opportunityId', 'title', 'status', 'product', 'requirements', 'extras', 'dates', 'owners'] as const
const PRODUCT_KEYS = ['id', 'name'] as const
const REQUIREMENT_KEYS = ['id', 'title', 'description'] as const
const EXTRA_KEYS = ['id', 'title', 'status'] as const
const DATE_KEYS = ['start', 'due'] as const
const OWNER_KEYS = ['project', 'commercial'] as const
const MAX_REVISION = 2147483647
const MAX_ITEMS = 100
const EMAIL = /[^\s@"]+@[^\s@"]+\.[a-z]{2,}/i
// Teléfono español: 9 cifras que empiezan por 6, 7, 8 o 9, con o sin +34/0034 (también pegado, como en
// «+34600111222» o «wa.me/34600111222») y con espacios, puntos o guiones. No puede ir pegado a otras cifras.
const PHONE = /(?<!\d)(?:(?:\+|00)?34[\s.-]*)?[6789](?:[\s.-]*\d){8}(?!\d)/

function textValues(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(textValues)
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(textValues)
  return []
}

const TEMPLATE_HINTS: { id: TemplateId; words: string[] }[] = [
  { id: 'restaurante', words: ['restaurante', 'carta digital', 'platos', 'menu del dia', 'fonda', 'marisqueria', 'tapas', 'reserva de mesa'] },
  { id: 'clinica', words: ['clinica', 'dental', 'dentista', 'fisioterapia', 'fisioterapeuta', 'medico', 'consulta medica', 'salud'] },
  { id: 'belleza', words: ['peluqueria', 'estetica', 'belleza', 'manicura', 'barberia'] },
  { id: 'reformas', words: ['reforma', 'albanil', 'fontanero', 'electricista', 'tejado', 'obra nueva'] },
  { id: 'industria', words: ['industria', 'fabrica', 'mecanizado', 'nave industrial', 'b2b'] },
]

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

const FORM_HREF: Record<string, string> = {
  restaurante: '#reservas',
  reformas: '#presupuesto',
  clinica: '#cita',
  belleza: '#reservas',
  servicios: '#contacto',
  industria: '#contacto',
}

const BRIEFING_HREF: Record<string, string> = {
  restaurante: '#carta',
  reformas: '#servicios',
  clinica: '#especialidades',
  belleza: '#tratamientos',
  servicios: '#servicios',
  industria: '#capacidades',
}

/** Elige plantilla y sector a partir del título y del briefing. Sin pistas, servicios. */
export function classifyHandoff(title: string, briefing: string[]): { templateId: TemplateId; sector: string } {
  // Palabras completas: «salud» no debe saltar con «saludo» ni «fonda» con «fondant».
  // Se admite el plural (-s, -es): «clínicas dentales», «restaurantes», «peluquerías».
  const words = ` ${fold([title, ...briefing].join(' ')).replace(/[^a-z0-9]+/g, ' ')} `
  const has = (word: string) => [` ${word} `, ` ${word}s `, ` ${word}es `].some((form) => words.includes(form))
  let best: { id: TemplateId; score: number } | null = null
  let tie = false
  for (const hint of TEMPLATE_HINTS) {
    const score = hint.words.reduce((sum, word) => sum + (has(word) ? 1 : 0), 0)
    if (score === 0) continue
    if (!best || score > best.score) {
      best = { id: hint.id, score }
      tie = false
    } else if (score === best.score) tie = true
  }
  // Si dos sectores empatan, mejor servicios y que lo decida una persona en Studio.
  const template = getTemplate(best && !tie ? best.id : 'servicios')
  return { templateId: template.id as TemplateId, sector: template.sector }
}

const STUDIO_STATUS: Record<(typeof STATUSES)[number], ProjectStatus | null> = {
  pending: 'nuevo',
  information: 'pendiente_informacion',
  development: 'en_produccion',
  review: 'revision_interna',
  delivered: 'entregado',
  maintenance: 'en_mantenimiento',
  cancelled: null,
}

export type HandoffDraft = {
  name: string
  client: string
  sector: string
  owner: string
  dueDate: string
  templateId: string
  status: ProjectStatus
  demo: boolean
  comercialId: string
  deliveryId: string
  revision: number
  briefing: string[]
}

export type HandoffResult =
  | { ok: true; draft: HandoffDraft }
  | { ok: false; reason: string }

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key))
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function isRfc3339(value: unknown): value is string {
  if (typeof value !== 'string' || !RFC3339.test(value)) return false
  const datePart = value.slice(0, 10)
  if (!isCalendarDate(datePart)) return false
  const time = value.slice(11)
  const match = time.match(/^(\d{2}):(\d{2}):(\d{2})/)
  if (!match) return false
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  return hours <= 23 && minutes <= 59 && seconds <= 60
}

/** Busca correos y teléfonos en los textos; las palabras «correo» o «teléfono» solas son requisitos, no datos. */
export function containsContactData(raw: unknown): boolean {
  return textValues(raw).some((text) => EMAIL.test(text) || PHONE.test(text))
}

export function validateStudioHandoff(raw: unknown): { ok: true } | { ok: false; reason: string } {
  const pack = asRecord(raw)
  if (!pack) return { ok: false, reason: 'La entrega no es un objeto.' }
  if (!hasOnlyKeys(pack, PACK_KEYS)) return { ok: false, reason: 'La entrega tiene campos que el contrato no admite.' }
  if (pack.contract !== 'ideark.studio.project-handoff') return { ok: false, reason: 'El contrato no es el de Studio.' }
  if (pack.version !== '0.1.0') return { ok: false, reason: 'La versión del contrato no es 0.1.0.' }
  if (pack.source !== 'ideark-comercial') return { ok: false, reason: 'El origen no es Ideark Comercial.' }
  if (!isUuid(pack.deliveryId)) return { ok: false, reason: 'Falta un deliveryId válido.' }
  if (!Number.isInteger(pack.revision) || Number(pack.revision) < 1 || Number(pack.revision) > MAX_REVISION) {
    return { ok: false, reason: 'La revisión no es válida.' }
  }
  if (!isRfc3339(pack.emittedAt)) {
    return { ok: false, reason: 'La fecha de emisión no es válida.' }
  }

  const project = asRecord(pack.project)
  if (!project) return { ok: false, reason: 'Falta el proyecto.' }
  if (!hasOnlyKeys(project, PROJECT_KEYS)) return { ok: false, reason: 'El proyecto tiene campos que el contrato no admite.' }
  if (!isUuid(project.id) || !isUuid(project.saleId) || !isUuid(project.opportunityId)) {
    return { ok: false, reason: 'Los identificadores del proyecto no son UUID.' }
  }
  if (!isText(project.title, 200)) return { ok: false, reason: 'El título del proyecto no es válido.' }
  if (!STATUSES.includes(project.status as (typeof STATUSES)[number])) {
    return { ok: false, reason: 'El estado del proyecto no pertenece al contrato.' }
  }

  const product = asRecord(project.product)
  if (!product || !hasOnlyKeys(product, PRODUCT_KEYS) || !isText(product.id, 80) || !isText(product.name, 200)) {
    return { ok: false, reason: 'El producto contratado no es válido.' }
  }

  if (!Array.isArray(project.requirements) || !Array.isArray(project.extras)) {
    return { ok: false, reason: 'Faltan requisitos o extras.' }
  }
  if (project.requirements.length > MAX_ITEMS || project.extras.length > MAX_ITEMS) {
    return { ok: false, reason: 'Hay más requisitos o extras de los que admite el contrato.' }
  }

  const ids: string[] = []
  for (const item of project.requirements) {
    const requirement = asRecord(item)
    if (
      !requirement
      || !hasOnlyKeys(requirement, REQUIREMENT_KEYS)
      || !isUuid(requirement.id)
      || !isText(requirement.title, 200)
      || !isText(requirement.description, 2000)
    ) {
      return { ok: false, reason: 'Hay un requisito incompleto.' }
    }
    ids.push(requirement.id)
  }
  for (const item of project.extras) {
    const extra = asRecord(item)
    if (
      !extra
      || !hasOnlyKeys(extra, EXTRA_KEYS)
      || !isUuid(extra.id)
      || !isText(extra.title, 200)
      || !EXTRA_STATUSES.includes(extra.status as (typeof EXTRA_STATUSES)[number])
    ) {
      return { ok: false, reason: 'Hay un extra incompleto.' }
    }
    ids.push(extra.id)
  }
  if (new Set(ids).size !== ids.length) return { ok: false, reason: 'Hay identificadores repetidos.' }

  const dates = asRecord(project.dates)
  if (!dates || !hasOnlyKeys(dates, DATE_KEYS) || !isCalendarDate(dates.start)) {
    return { ok: false, reason: 'La fecha de inicio no es válida.' }
  }
  if (dates.due !== null && !isCalendarDate(dates.due)) {
    return { ok: false, reason: 'La fecha de entrega no es válida.' }
  }
  if (typeof dates.due === 'string' && dates.due < dates.start) {
    return { ok: false, reason: 'La entrega es anterior al inicio.' }
  }

  const owners = asRecord(project.owners)
  if (!owners || !hasOnlyKeys(owners, OWNER_KEYS) || !isUuid(owners.project) || !isUuid(owners.commercial)) {
    return { ok: false, reason: 'Los responsables no son UUID opacos.' }
  }

  return { ok: true }
}

export function studioDraftFromHandoff(raw: unknown): HandoffResult {
  if (containsContactData(raw)) {
    return { ok: false, reason: 'La entrega no debe incluir datos de contacto.' }
  }

  const checked = validateStudioHandoff(raw)
  if (!checked.ok) return checked

  const pack = raw as {
    deliveryId: string
    revision: number
    project: {
      id: string
      title: string
      status: (typeof STATUSES)[number]
      product: { id: string }
      requirements: { title: string; description: string }[]
      extras: { title: string; status: string }[]
      dates: { start: string; due: string | null }
      owners: { project: string }
    }
  }

  const status = STUDIO_STATUS[pack.project.status]
  if (!status) {
    return { ok: false, reason: 'Studio 1.0 no tiene un estado cancelado. Esta entrega no se convierte en proyecto.' }
  }
  if (pack.project.product.id !== 'web') {
    return { ok: false, reason: 'Studio 1.0 solo produce webs. Este producto no se convierte.' }
  }

  const briefing = [
    ...pack.project.requirements.map((item) => `${item.title}: ${item.description}`),
    ...pack.project.extras
      .filter((item) => item.status === 'accepted')
      .map((item) => `Extra aceptado: ${item.title}`),
  ]
  const classified = classifyHandoff(pack.project.title, briefing)

  return {
    ok: true,
    draft: {
      name: pack.project.title.trim(),
      // El contrato trae saleId: la venta ya está ganada. Comercial no envía el nombre.
      client: 'Cliente ganado en Comercial',
      sector: classified.sector,
      owner: '',
      dueDate: pack.project.dates.due ?? '',
      templateId: classified.templateId,
      status,
      demo: false,
      comercialId: pack.project.id,
      deliveryId: pack.deliveryId,
      revision: pack.revision,
      briefing,
    },
  }
}

/**
 * El proyecto nace con la plantilla, pero el cuerpo visible y el ZIP no pueden
 * quedarse con el restaurante, la clínica o el despacho de demostración.
 * El briefing sustituye textos, menú y preguntas. Teléfonos, correos y
 * testimonios de la demo se vacían: Comercial no los envía y Studio no los inventa.
 */
export function applyHandoffToContent(content: SiteContent, draft: HandoffDraft): SiteContent {
  const briefing = draft.briefing.map((line) => line.trim()).filter(Boolean)
  const first = briefing[0] || draft.name
  const next = structuredClone(content)
  next.brandName = draft.name
  next.logoText = draft.name
  next.tagline = first
  next.about = briefing.join('\n') || draft.name
  next.seoTitle = draft.name
  next.seoDescription = first
  next.phone = ''
  next.whatsapp = ''
  next.email = ''
  next.address = ''
  next.city = ''
  next.postalCode = ''
  next.socials = []
  next.testimonials = []
  next.gallery = []
  next.team = []
  next.cases = []
  next.zones = []
  next.stats = briefing.map((line, index) => ({
    id: `brief-stat-${index + 1}`,
    label: (line.split(':')[0] || 'Requisito').trim(),
    value: line,
  }))
  next.hours = [{ id: 'h-briefing', day: 'Horario', hours: 'Pendiente de completar con el briefing' }]
  next.hero = {
    ...next.hero,
    kicker: draft.sector,
    title: draft.name,
    subtitle: first,
    image: '',
    cta: 'Contactar',
    ctaHref: FORM_HREF[draft.templateId] ?? '#contacto',
    secondaryCta: 'Ver el briefing',
    secondaryHref: BRIEFING_HREF[draft.templateId] ?? '#contenido',
  }
  next.menu = briefing.map((line, index) => {
    const split = line.indexOf(':')
    const name = (split >= 0 ? line.slice(0, split) : line).trim() || line
    const description = (split >= 0 ? line.slice(split + 1) : line).trim() || line
    return { id: `brief-${index + 1}`, group: 'Briefing', name, description, price: '' }
  })
  next.services = briefing.map((line, index) => {
    const split = line.indexOf(':')
    const title = (split >= 0 ? line.slice(0, split) : line).trim() || line
    const description = (split >= 0 ? line.slice(split + 1) : line).trim() || line
    return { id: `brief-svc-${index + 1}`, title, description, price: '', meta: 'Briefing' }
  })
  next.dailyMenu = {
    name: 'Briefing',
    price: '',
    courses: briefing.length ? briefing : [draft.name],
  }
  next.faqs = briefing.map((line, index) => ({
    id: `brief-faq-${index + 1}`,
    q: (line.split(':')[0] || 'Requisito').trim(),
    a: line,
  }))
  next.form = {
    ...next.form,
    title: 'Contacto',
    intro: 'Formulario local de prueba. No envía datos a ningún servidor.',
    note: 'La solicitud se registra en este dispositivo.',
    submitLabel: 'Registrar en este dispositivo',
  }
  for (const id of ['galeria', 'instalaciones', 'testimonios', 'equipo', 'proyectos', 'soluciones', 'comparativa', 'zonas', 'sectores']) {
    if (id in next.sections) next.sections[id] = false
  }
  next.footerNote = `${draft.name}. Borrador local a partir del briefing de Comercial. Contacto pendiente de completar en Studio.`
  return next
}

export function parseHandoffFile(raw: string): HandoffResult {
  try {
    return studioDraftFromHandoff(JSON.parse(raw) as unknown)
  } catch {
    return { ok: false, reason: 'No se ha podido leer el archivo.' }
  }
}

export type CancelledHandoff =
  | { ok: true; comercialId: string; deliveryId: string; revision: number }
  | { ok: false; cancelled: boolean; reason: string }

/** Una cancelación no crea proyecto. Si el UUID ya está en Studio, el almacén la anota. */
export function cancelledHandoffFromFile(raw: string): CancelledHandoff {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return { ok: false, cancelled: false, reason: 'No se ha podido leer el archivo.' }
  }
  const pack = asRecord(parsed)
  const project = pack ? asRecord(pack.project) : null
  if (!project || project.status !== 'cancelled') {
    return { ok: false, cancelled: false, reason: '' }
  }
  if (containsContactData(parsed)) {
    return { ok: false, cancelled: true, reason: 'La entrega no debe incluir datos de contacto.' }
  }
  const checked = validateStudioHandoff(parsed)
  if (!checked.ok) return { ok: false, cancelled: true, reason: checked.reason }
  const valid = parsed as { deliveryId: string; revision: number; project: { id: string; product: { id: string } } }
  if (valid.project.product.id !== 'web') {
    return { ok: false, cancelled: true, reason: 'Studio 1.0 solo produce webs. Este producto no se convierte.' }
  }
  return {
    ok: true,
    comercialId: valid.project.id,
    deliveryId: valid.deliveryId,
    revision: valid.revision,
  }
}
