/**
 * The demo's intake page: the clerk's board and its metrics, as fixed facts
 * laid out beside the request's clock (`page-context.ts`). Nothing here is
 * simulated or kept: every builder is a pure function of the context, so one
 * context always gives one answer.
 *
 * `demoIntake`, `demoIntakeMetrics` and `demoIntakeSession` answer the three
 * reads of `/p/<project>/intake` (`ui/intake.tsx`). The page is the team's,
 * in Spanish, as the canvas is, so its tickets and reasons are too.
 *
 * The showcase project draws every state there is; any other project gets a
 * smaller board of its own, or none.
 *
 * Fictional by house rule 5: made-up people, `example-org`, `example.org`.
 *
 * Browser-safe: it imports only `./page-context` (types aside).
 */
import type {
  IntakeLinkView,
  IntakeMetricsRow,
  IntakeMetricsView,
  IntakeParticipationRow,
  IntakePrecisionCorrection,
  IntakePrecisionFieldRow,
  IntakePrecisionView,
  IntakePrecisionWeekRow,
  IntakePrState,
  IntakeSessionView,
  IntakeStepView,
  IntakeTicketView,
  IntakeView,
} from "../contracts";
import { agoOf, SHOWCASE_ID, variantOf, type DemoPageContext } from "./page-context";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Minutes in an hour and in a day: a ticket's ages are written in minutes. */
const H = 60;
const D = 24 * H;
const DAY_MS = D * MINUTE;
const WEEK_MS = 7 * DAY_MS;

/* ------------------------------------------------------------ the project */

/** Who reports in the demo's channels. First names only: nobody real. */
const PEOPLE = ["sam", "kai", "noor", "ines", "teo", "mara", "lupe", "dani"] as const;

/**
 * The intake board is a board of its own, beside the team's tracker, so its
 * keys are not spelled with the project's prefix: a report is `INT-7` until
 * it moves to the team, where it is `<prefix>412`.
 */
const INTAKE_PREFIX = "INT-";
const INTAKE_SITE = "https://example-org.atlassian.net";
const intakeKey = (n: number): string => `${INTAKE_PREFIX}${n}`;
const intakeUrl = (n: number): string => `${INTAKE_SITE}/browse/${intakeKey(n)}`;

const clerkOf = (context: DemoPageContext): string | null => context.roster.find((loop) => loop.role === "clerk")?.name ?? null;

/**
 * What a project's intake page shows. The showcase has the whole board; a
 * project with nobody on its roster has no clerk to file anything; of the
 * rest, one in four has a clerk that has not published yet, so the demo also
 * shows the page with nothing on it.
 */
type BoardKind = "full" | "small" | "unpublished" | "no-clerk";

function boardKind(context: DemoPageContext): BoardKind {
  if (context.id === SHOWCASE_ID) return "full";
  if (context.roster.length === 0) return "no-clerk";
  return variantOf(context, "published", 4) === 0 ? "unpublished" : "small";
}

/** The clerk's own two refusals, word for word (`clerk/clerk-intake.ts`). */
const NO_CLERK = "Este proyecto no tiene un clerk en su roster.";
const UNPUBLISHED = "El clerk todavía no ha publicado los tickets: aparecen en la próxima actualización del canvas.";

/* ------------------------------------------------------------ the tickets */

interface Report {
  summary: string;
  app: string;
  type: string;
}

/** What people report: the pool every board but the showcase's hand-written rows draws from. */
const REPORTS: readonly Report[] = [
  { summary: "El buscador no encuentra clientes con tilde en el apellido", app: "Panel web", type: "Bug" },
  { summary: "Agregar un filtro por fecha en el listado de pedidos", app: "Panel web", type: "Mejora" },
  { summary: "La notificación de pago llega dos veces", app: "Notificaciones", type: "Bug" },
  { summary: "El PDF de la factura sale con el logo cortado", app: "Facturación", type: "Bug" },
  { summary: "Permitir descargar el historial completo en Excel", app: "Panel web", type: "Mejora" },
  { summary: "La app pide iniciar sesión cada vez que se abre", app: "App móvil", type: "Bug" },
  { summary: "El total del carrito no descuenta el cupón aplicado", app: "App móvil", type: "Bug" },
  { summary: "Mostrar el estado del envío en la pantalla de inicio", app: "App móvil", type: "Mejora" },
  { summary: "La API devuelve 500 al pedir una página sin resultados", app: "API", type: "Bug" },
  { summary: "Documentar el límite de peticiones por minuto", app: "API", type: "Tarea" },
  { summary: "El correo de bienvenida muestra el nombre de otra cuenta", app: "Notificaciones", type: "Bug" },
  { summary: "Agregar modo oscuro al panel de administración", app: "Panel web", type: "Mejora" },
  { summary: "La nota de crédito no aparece en el resumen mensual", app: "Facturación", type: "Bug" },
  { summary: "El botón de volver cierra la app en lugar de retroceder", app: "App móvil", type: "Bug" },
  { summary: "Avisar por correo cuando una factura queda vencida", app: "Facturación", type: "Mejora" },
  { summary: "El selector de sucursal se reinicia al cambiar de pestaña", app: "Panel web", type: "Bug" },
  { summary: "Revisar por qué el reporte semanal tarda más de un minuto", app: "API", type: "Tarea" },
  { summary: "Las notificaciones push no suenan en modo silencio parcial", app: "Notificaciones", type: "Consulta" },
  { summary: "Permitir editar la dirección después de confirmar el pedido", app: "App móvil", type: "Mejora" },
  { summary: "El gráfico de ventas muestra el mes anterior al entrar", app: "Panel web", type: "Bug" },
  { summary: "El webhook de pagos reintenta sin esperar entre intentos", app: "API", type: "Bug" },
  { summary: "Sumar el impuesto por línea y no sobre el total", app: "Facturación", type: "Bug" },
  { summary: "Agregar un acceso directo para repetir el último pedido", app: "App móvil", type: "Mejora" },
  { summary: "El resumen diario llega a las tres de la mañana", app: "Notificaciones", type: "Bug" },
];

/** A report long enough to need the dialog: the table cuts it, the dialog shows it whole. */
const LONG_SUMMARY = [
  "Varios clientes no pueden terminar la compra desde ayer en la tarde.",
  "",
  "Pasos: agregar dos productos, aplicar un cupón, elegir retiro en tienda y pagar con tarjeta. La pantalla queda cargando y después de un minuto vuelve al carrito sin mensaje de error. El cobro sí aparece en el banco en dos de los cuatro casos que revisamos.",
  "",
  "Lo vimos en la app y en el panel web. No pasa con despacho a domicilio ni sin cupón. Soporte ya recibió cuatro reportes iguales en el canal y dos por correo (soporte@example.org), así que conviene verlo antes del fin de semana.",
].join("\n");

type TicketFields = Pick<IntakeTicketView, "summary" | "status" | "stage"> &
  Partial<Omit<IntakeTicketView, "key" | "url" | "summary" | "status" | "stage">>;

/** One ticket: what it says, over the blanks a ticket that does not say leaves. */
const ticket = (n: number, fields: TicketFields): IntakeTicketView => ({
  key: intakeKey(n),
  url: intakeUrl(n),
  app: null,
  type: null,
  priority: null,
  difficulty: null,
  storyPoints: null,
  assignee: null,
  reporter: null,
  created: null,
  closedAt: null,
  movedTo: null,
  movedToUrl: null,
  reports: 1,
  onCanvas: false,
  trail: [],
  ...fields,
});

/** The stages of a trail, each stamped an age (in minutes) before the request. */
function stepsOf(context: DemoPageContext) {
  const at = (minutes: number): string => agoOf(context, minutes * MINUTE);
  const teamKey = (n: number): string => `${context.tracker.prefix}${n}`;
  const teamUrl = (n: number): string | null => context.tracker.link?.replace("{n}", String(n)) ?? null;
  return {
    at,
    teamKey,
    teamUrl,
    slack: (n: number, minutes: number, reporter: string | null): IntakeStepView => ({
      kind: "slack",
      url: `https://example-org.slack.com/archives/soporte/p${n}`,
      at: at(minutes),
      reporter,
    }),
    filed: (n: number, status: string, minutes: number): IntakeStepView => ({ kind: "intake", key: intakeKey(n), url: intakeUrl(n), status, at: at(minutes) }),
    team: (n: number, status: string, minutes: number): IntakeStepView => ({ kind: "team", key: teamKey(n), url: teamUrl(n), status, held: false, at: at(minutes) }),
    pr: (number: number, state: IntakePrState, minutes: number, repo = context.repo): IntakeStepView => ({
      kind: "pr",
      repo,
      number,
      url: `https://github.com/${repo}/pull/${number}`,
      state,
      at: at(minutes),
    }),
  };
}

/**
 * The showcase's board: one row at least for every signal the Seguimiento
 * column draws, every stage, PR state and assignee, the odd shapes a snapshot
 * may carry (no trail, no date, a field the page has no label for), and then
 * enough older rows that the table pages.
 */
function fullBoard(context: DemoPageContext): IntakeTicketView[] {
  const { at, teamKey, teamUrl, slack, filed, team, pr } = stepsOf(context);
  /** A second repository of the same project, so a ticket can carry PRs in two. */
  const mobileRepo = `${context.repo}-mobile`;
  /** Reported in the channel and filed three minutes later: how most trails begin. */
  const reported = (n: number, minutes: number, reporter: string, status: string): IntakeStepView[] => [slack(n, minutes + 3, reporter), filed(n, status, minutes)];

  const states: IntakeTicketView[] = [
    ticket(148, {
      summary: "La app se cierra al adjuntar una foto desde la galería",
      status: "Por confirmar",
      stage: "abierto",
      app: "App móvil",
      type: "Bug",
      priority: "High",
      difficulty: "medium",
      storyPoints: 3,
      reporter: "sam",
      created: at(6),
      onCanvas: true,
      trail: reported(148, 6, "sam", "Por confirmar"),
    }),
    // Only the Slack report so far: the clerk has seen it and not filed it.
    ticket(147, {
      summary: "El botón de exportar a CSV no responde en el navegador del tablet",
      status: "Por confirmar",
      stage: "abierto",
      app: "Panel web",
      type: "Bug",
      reporter: "kai",
      created: at(14),
      onCanvas: true,
      trail: [slack(147, 14, "kai")],
    }),
    ticket(146, {
      summary: "Cambiar el orden de las pestañas del perfil",
      status: "Por decidir",
      stage: "abierto",
      app: "App móvil",
      type: "Mejora",
      priority: "Sin Prioridad",
      reporter: "noor",
      created: at(45),
      onCanvas: true,
      trail: reported(146, 45, "noor", "Por decidir"),
    }),
    ticket(145, {
      summary: "El correo de recuperación de clave llega sin el enlace",
      status: "Confirmado",
      stage: "abierto",
      app: "Notificaciones",
      type: "Bug",
      priority: "Highest",
      difficulty: "easy",
      storyPoints: 1,
      assignee: "agente",
      reporter: "ines",
      created: at(2 * H),
      onCanvas: true,
      trail: [...reported(145, 2 * H, "ines", "Por confirmar"), filed(145, "Confirmado", 95)],
    }),
    ticket(144, {
      summary: "Los precios con decimales se redondean mal en el resumen del pedido",
      status: "Movido",
      stage: "movido",
      app: "Facturación",
      type: "Bug",
      priority: "High",
      difficulty: "medium",
      storyPoints: 5,
      assignee: "agente",
      reporter: "teo",
      created: at(5 * H),
      movedTo: teamKey(512),
      movedToUrl: teamUrl(512),
      onCanvas: true,
      trail: [...reported(144, 5 * H, "teo", "Movido"), team(512, "En curso", 4 * H)],
    }),
    ticket(143, {
      summary: "Agregar la fecha de entrega estimada al correo de confirmación",
      status: "Movido",
      stage: "movido",
      app: "Notificaciones",
      type: "Mejora",
      priority: "Medium",
      difficulty: "easy",
      storyPoints: 2,
      assignee: "persona",
      reporter: "mara",
      created: at(9 * H),
      movedTo: teamKey(511),
      movedToUrl: teamUrl(511),
      onCanvas: true,
      trail: [...reported(143, 9 * H, "mara", "Movido"), team(511, "En revisión", 3 * H)],
    }),
    // A blocked team ticket stays blocked on the page even with a PR after it.
    ticket(142, {
      summary: "La sincronización de inventario se detiene con más de mil productos",
      status: "Movido",
      stage: "movido",
      app: "API",
      type: "Bug",
      priority: "High",
      difficulty: "hard",
      storyPoints: 8,
      assignee: "agente",
      reporter: "lupe",
      created: at(D),
      movedTo: teamKey(509),
      movedToUrl: teamUrl(509),
      onCanvas: true,
      trail: [...reported(142, D, "lupe", "Movido"), team(509, "Bloqueado", 20 * H), pr(331, "abierto", 16 * H)],
    }),
    ticket(141, {
      summary: "Migrar los recordatorios al nuevo proveedor de correo",
      status: "Movido",
      stage: "movido",
      app: "Notificaciones",
      type: "Tarea",
      priority: "Low",
      difficulty: "hard",
      storyPoints: 8,
      assignee: "persona",
      reporter: "dani",
      created: at(D + 6 * H),
      movedTo: teamKey(507),
      movedToUrl: teamUrl(507),
      trail: [...reported(141, D + 6 * H, "dani", "Movido"), team(507, "En pausa", D)],
    }),
    ticket(140, {
      summary: "El filtro de categorías pierde la selección al volver atrás",
      status: "Confirmado",
      stage: "abierto",
      app: "Panel web",
      type: "Bug",
      priority: "Medium",
      difficulty: "easy",
      storyPoints: 2,
      assignee: "agente",
      reporter: "sam",
      created: at(D + 12 * H),
      onCanvas: true,
      trail: [...reported(140, D + 12 * H, "sam", "Confirmado"), pr(329, "abierto", D + 2 * H)],
    }),
    ticket(139, {
      summary: "Mostrar el saldo a favor en la pantalla de pago",
      status: "Confirmado",
      stage: "abierto",
      app: "App móvil",
      type: "Mejora",
      priority: "Medium",
      difficulty: "medium",
      storyPoints: 3,
      assignee: "agente",
      reporter: "kai",
      created: at(D + 20 * H),
      onCanvas: true,
      trail: [...reported(139, D + 20 * H, "kai", "Confirmado"), pr(87, "borrador", D + 9 * H, mobileRepo)],
    }),
    ticket(138, {
      summary: "El enlace de cancelar suscripción lleva a una página en blanco",
      status: "Mergeado",
      stage: "cerrado",
      app: "Notificaciones",
      type: "Bug",
      priority: "High",
      difficulty: "easy",
      storyPoints: 1,
      assignee: "agente",
      reporter: "noor",
      created: at(2 * D),
      closedAt: at(D + 4 * H),
      onCanvas: true,
      trail: [...reported(138, 2 * D, "noor", "Mergeado"), pr(326, "mergeado", D + 4 * H)],
    }),
    // The fix landed; a teammate's later attempt, closed unmerged, does not undo it.
    ticket(137, {
      summary: "El código de verificación vence antes de que llegue el mensaje",
      status: "Mergeado",
      stage: "cerrado",
      app: "App móvil",
      type: "Bug",
      priority: "Highest",
      difficulty: "medium",
      storyPoints: 5,
      assignee: "agente",
      reporter: "ines",
      created: at(3 * D),
      closedAt: at(2 * D + 5 * H),
      reports: 3,
      trail: [...reported(137, 3 * D, "ines", "Mergeado"), pr(322, "mergeado", 2 * D + 5 * H), pr(85, "cerrado", 2 * D + 2 * H, mobileRepo)],
    }),
    ticket(136, {
      summary: "Ordenar el listado de clientes por última compra",
      status: "Confirmado",
      stage: "abierto",
      app: "Panel web",
      type: "Mejora",
      priority: "Low",
      difficulty: "medium",
      storyPoints: 3,
      assignee: "persona",
      reporter: "teo",
      created: at(3 * D + 8 * H),
      trail: [...reported(136, 3 * D + 8 * H, "teo", "Confirmado"), pr(319, "cerrado", 3 * D)],
    }),
    // Marked merged by hand: no PR names it, and the page says so.
    ticket(135, {
      summary: "Corregir la ortografía del mensaje de pago rechazado",
      status: "Mergeado",
      stage: "cerrado",
      app: "App móvil",
      type: "Bug",
      priority: "Lowest",
      difficulty: "easy",
      storyPoints: 1,
      assignee: "persona",
      reporter: "mara",
      created: at(4 * D),
      closedAt: at(3 * D + 20 * H),
      trail: reported(135, 4 * D, "mara", "Mergeado"),
    }),
    ticket(134, {
      summary: "Un cliente no podía cambiar su correo: era una cuenta duplicada",
      status: "Resuelto",
      stage: "cerrado",
      app: "Panel web",
      type: "Consulta",
      priority: "Medium",
      difficulty: "easy",
      assignee: "persona",
      reporter: "lupe",
      created: at(5 * D),
      closedAt: at(4 * D + 21 * H),
      trail: reported(134, 5 * D, "lupe", "Resuelto"),
    }),
    ticket(133, {
      summary: "Pedir la huella en cada compra, sin excepción",
      status: "Descartado",
      stage: "cerrado",
      app: "App móvil",
      type: "Mejora",
      priority: "Low",
      reporter: "dani",
      created: at(6 * D),
      closedAt: at(5 * D + 18 * H),
      trail: reported(133, 6 * D, "dani", "Descartado"),
    }),
    ticket(132, {
      summary: "Volver al diseño anterior del menú principal",
      status: "No se hace",
      stage: "cerrado",
      app: "Panel web",
      type: "Mejora",
      priority: "Lowest",
      reporter: "sam",
      created: at(6 * D + 5 * H),
      closedAt: at(6 * D),
      reports: 2,
      trail: reported(132, 6 * D + 5 * H, "sam", "No se hace"),
    }),
    // Confirmed for the team, and the team's ticket not created yet.
    ticket(131, {
      summary: "Enviar el comprobante también al correo de facturación",
      status: "Confirmado",
      stage: "abierto",
      app: "Facturación",
      type: "Mejora",
      priority: "Medium",
      difficulty: "medium",
      storyPoints: 3,
      assignee: "persona",
      reporter: "kai",
      created: at(7 * H),
      onCanvas: true,
      trail: [...reported(131, 7 * H, "kai", "Confirmado"), { kind: "team", key: null, url: null, status: null, held: true, at: at(6 * H) }],
    }),
    // Moved, with the team's key known and no link to it: the number is plain text.
    ticket(130, {
      summary: "Integrar el nuevo medio de pago con cuotas",
      status: "Movido",
      stage: "movido",
      app: "Facturación",
      type: "Tarea",
      priority: "High",
      difficulty: "hard",
      storyPoints: 13,
      assignee: "persona",
      reporter: "noor",
      created: at(8 * D),
      movedTo: teamKey(498),
      trail: reported(130, 8 * D, "noor", "Movido"),
    }),
    // A status the page has no meaning for is shown as written.
    ticket(129, {
      summary: "El lector de códigos no reconoce las etiquetas nuevas",
      status: "Esperando al proveedor",
      stage: "abierto",
      app: "App móvil",
      type: "Bug",
      priority: "Medium",
      difficulty: "hard",
      reporter: "ines",
      created: at(9 * D),
      trail: reported(129, 9 * D, "ines", "Esperando al proveedor"),
    }),
    // A snapshot from before trails were recorded: the cell is the ticket's own link.
    ticket(128, {
      summary: "Actualizar los textos legales del registro",
      status: "En curso",
      stage: "abierto",
      app: "Panel web",
      priority: "Low",
      difficulty: "easy",
      storyPoints: 1,
      assignee: "persona",
      created: at(10 * D),
    }),
    // A team step that names neither its ticket nor a status.
    ticket(127, {
      summary: "Revisar los permisos del rol de supervisor",
      status: "Movido",
      stage: "movido",
      app: "Panel web",
      type: "Tarea",
      reporter: "teo",
      created: at(11 * D),
      trail: [...reported(127, 11 * D, "teo", "Movido"), { kind: "team", key: null, url: null, status: null, held: false, at: at(10 * D) }],
    }),
    ticket(126, {
      summary: LONG_SUMMARY,
      status: "Movido",
      stage: "movido",
      app: "App móvil",
      type: "Bug",
      priority: "Highest",
      difficulty: "hard",
      storyPoints: 13,
      assignee: "agente",
      reporter: "mara",
      created: at(12 * D),
      movedTo: teamKey(494),
      movedToUrl: teamUrl(494),
      reports: 6,
      trail: [...reported(126, 12 * D, "mara", "Movido"), team(494, "Listo para QA", 11 * D)],
    }),
    // Nothing but the summary: no app, date, reporter or a known priority.
    ticket(125, {
      summary: "Consulta sin clasificar: preguntan si se puede pagar por transferencia",
      status: "Por decidir",
      stage: "abierto",
      type: "Consulta",
      priority: "Urgente",
      difficulty: "xl",
      reports: 2,
      trail: [{ kind: "slack", url: null, at: null, reporter: null }, { kind: "intake", key: intakeKey(125), url: null, status: "Por decidir", at: null }],
    }),
    ticket(124, {
      summary: "El resumen de ventas duplica los pedidos devueltos",
      status: "Movido",
      stage: "movido",
      app: "API",
      type: "Bug",
      priority: "High",
      difficulty: "medium",
      storyPoints: 5,
      assignee: "agente",
      reporter: "lupe",
      created: at(14 * D),
      closedAt: at(12 * D + 3 * H),
      movedTo: teamKey(489),
      movedToUrl: teamUrl(489),
      trail: [...reported(124, 14 * D, "lupe", "Movido"), team(489, "Done", 12 * D + 3 * H), pr(308, "mergeado", 12 * D + 4 * H)],
    }),
    ticket(123, {
      summary: "Agregar el número de seguimiento a la vista del pedido",
      status: "Movido",
      stage: "movido",
      app: "App móvil",
      type: "Mejora",
      priority: "Medium",
      difficulty: "easy",
      storyPoints: 2,
      assignee: "persona",
      reporter: "dani",
      created: at(16 * D),
      closedAt: at(13 * D),
      movedTo: teamKey(481),
      movedToUrl: teamUrl(481),
      trail: [...reported(123, 16 * D, "dani", "Movido"), team(481, "Done", 13 * D)],
    }),
    ticket(122, {
      summary: "Exportar las facturas en un formato que ya nadie usa",
      status: "Cancelado",
      stage: "cerrado",
      app: "Facturación",
      type: "Mejora",
      priority: "Lowest",
      reporter: "sam",
      created: at(18 * D),
      closedAt: at(17 * D),
      trail: reported(122, 18 * D, "sam", "Cancelado"),
    }),
    // A team board that names its columns in English reads the same.
    ticket(121, {
      summary: "Limitar los intentos de inicio de sesión por dispositivo",
      status: "Movido",
      stage: "movido",
      app: "API",
      type: "Tarea",
      priority: "High",
      difficulty: "medium",
      storyPoints: 5,
      assignee: "agente",
      reporter: "kai",
      created: at(19 * D),
      movedTo: teamKey(476),
      movedToUrl: teamUrl(476),
      trail: [...reported(121, 19 * D, "kai", "Movido"), team(476, "In Progress", 18 * D)],
    }),
    ticket(120, {
      summary: "Permitir pedidos sin cuenta registrada",
      status: "Por decidir",
      stage: "abierto",
      app: "App móvil",
      type: "Mejora",
      priority: "Medium",
      difficulty: "hard",
      reporter: "noor",
      created: at(20 * D),
      reports: 4,
      trail: reported(120, 20 * D, "noor", "Por decidir"),
    }),
    ticket(119, {
      summary: "Enviar un mensaje de texto por cada cambio de estado del pedido",
      status: "No se hace",
      stage: "cerrado",
      app: "Notificaciones",
      type: "Mejora",
      priority: "Low",
      reporter: "ines",
      created: at(23 * D),
      closedAt: at(22 * D),
      trail: reported(119, 23 * D, "ines", "No se hace"),
    }),
  ];

  // The history under them: closed and moved work of the last ten weeks.
  const history = REPORTS.map((report, index): IntakeTicketView => {
    const n = 118 - index;
    const age = (24 + index * 2) * D + ((index * 7) % 11) * H;
    const reporter = PEOPLE[index % PEOPLE.length]!;
    const common = {
      summary: report.summary,
      app: report.app,
      type: report.type,
      priority: (["Medium", "High", "Low", "Medium", "Lowest"] as const)[index % 5]!,
      difficulty: (["easy", "medium", "hard"] as const)[index % 3]!,
      storyPoints: ([1, 2, 3, 5, 8] as const)[index % 5]!,
      reporter,
      created: at(age),
      reports: index % 6 === 0 ? 2 : 1,
    };
    const closed = at(age - (1 + (index % 3)) * D);
    if (index % 3 === 0) {
      return ticket(n, {
        ...common,
        status: "Mergeado",
        stage: "cerrado",
        assignee: "agente",
        closedAt: closed,
        trail: [...reported(n, age, reporter, "Mergeado"), pr(300 - index, "mergeado", age - (1 + (index % 3)) * D)],
      });
    }
    if (index % 3 === 1) {
      return ticket(n, {
        ...common,
        status: "Movido",
        stage: "movido",
        assignee: index % 2 === 0 ? "agente" : "persona",
        closedAt: closed,
        movedTo: teamKey(470 - index),
        movedToUrl: teamUrl(470 - index),
        trail: [...reported(n, age, reporter, "Movido"), team(470 - index, "Done", age - (1 + (index % 3)) * D)],
      });
    }
    return ticket(n, { ...common, status: "Resuelto", stage: "cerrado", assignee: "persona", closedAt: closed, trail: reported(n, age, reporter, "Resuelto") });
  });

  return [...states, ...history];
}

/** How old each row of a small board is, in minutes: a report from this morning down to one of six weeks ago. */
const SMALL_AGES = [12, 95, 4 * H, 9 * H, D, 2 * D, 3 * D, 5 * D, 8 * D, 12 * D, 17 * D, 23 * D, 30 * D, 41 * D] as const;

/**
 * Any other project's board: five to thirteen tickets of its own, picked and
 * numbered by the project's id, walking the six commonest shapes a report
 * takes, newest first.
 */
function smallBoard(context: DemoPageContext): IntakeTicketView[] {
  const { at, teamKey, teamUrl, slack, filed, team, pr } = stepsOf(context);
  const count = 5 + variantOf(context, "intake-count", 9);
  const first = 12 + variantOf(context, "intake-first", 180);
  const pool = variantOf(context, "intake-pool", REPORTS.length);
  const shape = variantOf(context, "intake-shape", 6);
  const who = variantOf(context, "intake-who", PEOPLE.length);
  return Array.from({ length: count }, (_, index): IntakeTicketView => {
    const n = first + count - index;
    const age = SMALL_AGES[index]!;
    // Five and the pool's length share no factor, so no summary repeats on one board.
    const report = REPORTS[(pool + index * 5) % REPORTS.length]!;
    const reporter = PEOPLE[(who + index * 3) % PEOPLE.length]!;
    const start = (status: string): IntakeStepView[] => [slack(n, age + 3, reporter), filed(n, status, age)];
    const common = {
      summary: report.summary,
      app: report.app,
      type: report.type,
      priority: (["Medium", "High", "Low"] as const)[(shape + index) % 3]!,
      difficulty: (["easy", "medium", "hard"] as const)[(pool + index) % 3]!,
      storyPoints: ([1, 2, 3, 5] as const)[(pool + index) % 4]!,
      reporter,
      created: at(age),
      onCanvas: index < 6,
    };
    const number = 40 + ((first + index * 13) % 400);
    switch ((shape + index) % 6) {
      case 0:
        return ticket(n, { ...common, status: "Por confirmar", stage: "abierto", difficulty: null, storyPoints: null, trail: start("Por confirmar") });
      case 1:
        return ticket(n, { ...common, status: "Confirmado", stage: "abierto", assignee: "agente", trail: start("Confirmado") });
      case 2:
        return ticket(n, { ...common, status: "Confirmado", stage: "abierto", assignee: "agente", trail: [...start("Confirmado"), pr(number, "abierto", age / 2)] });
      case 3:
        return ticket(n, {
          ...common,
          status: "Movido",
          stage: "movido",
          assignee: "persona",
          movedTo: teamKey(number),
          movedToUrl: teamUrl(number),
          trail: [...start("Movido"), team(number, "En curso", age / 2)],
        });
      case 4:
        return ticket(n, {
          ...common,
          status: "Mergeado",
          stage: "cerrado",
          assignee: "agente",
          closedAt: at(age / 3),
          trail: [...start("Mergeado"), pr(number, "mergeado", age / 3)],
        });
      default:
        return ticket(n, { ...common, status: "Resuelto", stage: "cerrado", assignee: "persona", closedAt: at(age / 4), trail: start("Resuelto") });
    }
  });
}

/** The sidebar's shortcuts: the project's repository, and the boards the tickets live on. */
function linksOf(context: DemoPageContext): IntakeLinkView[] {
  const links: IntakeLinkView[] = [
    { group: "GitHub", label: context.repo, url: `https://github.com/${context.repo}` },
    { group: "GitHub", label: "Pull requests", url: `https://github.com/${context.repo}/pulls` },
    { group: "Jira", label: "Tablero de intake", url: `${INTAKE_SITE}/jira/software/projects/INT/boards/1` },
  ];
  // Only a Jira team board belongs under "Jira"; the page has no group for another tracker.
  const site = context.tracker.kind === "jira" ? /^https:\/\/[^/]+/.exec(context.tracker.link ?? "")?.[0] : undefined;
  if (site !== undefined) links.push({ group: "Jira", label: "Tablero del equipo", url: `${site}/issues` });
  return links;
}

const unavailableIntake = (context: DemoPageContext, reason: string): IntakeView => ({
  v: 1,
  available: false,
  reason,
  loop: clerkOf(context),
  generatedAt: null,
  source: null,
  mode: null,
  canvasRowCap: null,
  title: null,
  links: [],
  tickets: [],
});

/**
 * `GET /api/intake`: the clerk's board for the project. The showcase's is
 * live and whole; another project's is small and may be a quiet or a shadow
 * run, which the page's header says; a project without a clerk, or with one
 * that has not published, gets the clerk's own reason and no tickets.
 */
export function demoIntake(context: DemoPageContext): IntakeView {
  const kind = boardKind(context);
  if (kind === "no-clerk") return unavailableIntake(context, NO_CLERK);
  if (kind === "unpublished") return unavailableIntake(context, UNPUBLISHED);
  if (kind === "full") {
    return {
      v: 1,
      available: true,
      reason: null,
      loop: clerkOf(context),
      generatedAt: agoOf(context, 40 * SECOND),
      source: "jira",
      mode: "live",
      canvasRowCap: 15,
      title: context.id,
      links: linksOf(context),
      tickets: fullBoard(context),
    };
  }
  const mode = (["live", "quiet", "shadow"] as const)[variantOf(context, "intake-clerk-mode", 3)]!;
  const bare = variantOf(context, "intake-bare", 3) === 0;
  return {
    v: 1,
    available: true,
    reason: null,
    loop: clerkOf(context),
    generatedAt: agoOf(context, (20 + variantOf(context, "intake-read", 30)) * SECOND),
    // A shadow run files nothing on the board: its tickets come from its own ledger.
    source: mode === "shadow" ? "shadow" : "jira",
    mode,
    canvasRowCap: bare ? null : 15,
    // A snapshot written before the title and the shortcuts were recorded.
    title: bare ? null : context.id,
    links: bare ? [] : linksOf(context),
    tickets: smallBoard(context),
  };
}

/* ------------------------------------------------------------ the metrics */

/** A correction long enough that the page cuts it: a rewritten description. */
const LONG_DESCRIPTION =
  "El cliente indica que al pagar con tarjeta la pantalla queda cargando y vuelve al carrito sin mensaje. Ocurre solo con retiro en tienda y un cupón aplicado; con despacho a domicilio el pago termina bien.";

/** What confirmers change most, clerk to person: a text, a number and an empty side among them. */
const CHANGES: IntakeMetricsRow["topChanges"] = [
  { field: "priority", agent: "Medium", human: "High", count: 4 },
  { field: "difficulty", agent: "easy", human: "medium", count: 3 },
  { field: "storyPoints", agent: 3, human: 5, count: 2 },
  { field: "type", agent: "Bug", human: "Mejora", count: 2 },
  { field: "app", agent: null, human: "Panel web", count: 1 },
  { field: "assigneeKind", agent: "agente", human: "persona", count: 1 },
  { field: "description", agent: LONG_DESCRIPTION, human: "No se puede pagar con cupón y retiro en tienda.", count: 1 },
];

/** How long a confirmation took, by the median: minutes, hours and days all read differently. */
const LATENCIES = [4 * MINUTE, 38 * MINUTE, 3.2 * 60 * MINUTE, 26 * 60 * MINUTE, 3.5 * DAY_MS] as const;

/** One metrics row whose numbers add up: every report is valuable, noise, a duplicate or still pending. */
function metricsRow(key: string, reports: number, seed: number, label?: string): IntakeMetricsRow {
  const noise = Math.floor((reports * (1 + (seed % 3))) / 10);
  const duplicates = Math.floor((reports * (1 + (seed % 2))) / 12);
  // A lone report is still waiting on its confirmation: the row whose rates have nothing under them.
  const pending = reports === 1 ? 1 : Math.min(reports - noise - duplicates, seed % 3);
  const valuable = reports - noise - duplicates - pending;
  const confirmed = valuable;
  const overridden = Math.floor((confirmed * (2 + (seed % 3))) / 10);
  const byField: [string, number][] = [
    ["priority", Math.ceil(overridden / 2)],
    ["difficulty", Math.floor(overridden / 3)],
    ["storyPoints", Math.floor(overridden / 4)],
    ["type", seed % 4 === 0 && overridden > 0 ? 1 : 0],
  ];
  const corrected = byField.filter(([, count]) => count > 0);
  return {
    key,
    ...(label === undefined ? {} : { label }),
    reports,
    valuable,
    noise,
    pending,
    duplicates,
    noiseRate: reports === 0 ? null : noise / reports,
    confirmed,
    overrideRate: confirmed === 0 ? null : overridden / confirmed,
    overridesByField: Object.fromEntries(corrected),
    overrideRateByField: Object.fromEntries(corrected.map(([field, count]) => [field, count / confirmed])),
    topChanges: overridden === 0 ? [] : Array.from({ length: 1 + (seed % 3) }, (_, index) => CHANGES[(seed + index * 2) % CHANGES.length]!),
    medianConfirmLatencyMs: confirmed === 0 ? null : LATENCIES[seed % LATENCIES.length]!,
  };
}

/** `total` split over `parts` shares of uneven size, the remainder on the last: weeks and apps are never level. */
function spread(total: number, parts: number, seed: number): number[] {
  const weights = Array.from({ length: parts }, (_, index) => 1 + ((seed + index * 7) % 5));
  const sum = weights.reduce((a, b) => a + b, 0);
  const shares = weights.map((weight) => Math.floor((total * weight) / sum));
  shares[parts - 1]! += total - shares.reduce((a, b) => a + b, 0);
  return shares;
}

/** The ISO 8601 week (`2026-W43`) an instant falls in: the key the clerk's weekly rows carry. */
function isoWeekOf(ms: number): string {
  const instant = new Date(ms);
  const day = new Date(Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate()));
  // The ISO week belongs to the year of its Thursday.
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const week = Math.ceil(((day.getTime() - Date.UTC(day.getUTCFullYear(), 0, 1)) / DAY_MS + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const EMPTY_PRECISION: IntakePrecisionView = { confirmed: 0, exact: 0, precision: null, byField: [], byWeek: [], corrections: [] };

const emptyMetrics = (context: DemoPageContext, available: boolean, reason: string | null): IntakeMetricsView => ({
  v: 1,
  available,
  reason,
  loop: clerkOf(context),
  generatedAt: agoOf(context, 0),
  skippedLines: 0,
  modes: { shadow: 0, quiet: 0, live: 0 },
  byReporter: [],
  byApp: [],
  byWeek: [],
  participation: [],
  precision: EMPTY_PRECISION,
});

/** How many reports each reporter filed, busiest first: a channel has two or three regulars and a tail. */
const REPORT_COUNTS = [34, 21, 17, 12, 9, 6, 3, 1] as const;
const APPS = ["App móvil", "Panel web", "API", "Facturación", "Notificaciones"] as const;
/** Every field a confirmer can correct, and one the page has no label for. */
const PRECISION_FIELDS = ["priority", "difficulty", "storyPoints", "type", "app", "assigneeKind", "assignee", "summary", "description", "labels"] as const;

/**
 * `GET /api/intake/metrics`: the operator's numbers behind the board. They
 * follow the board: none without a clerk, all zeroes before the first
 * publication, twelve weeks of eight reporters on the showcase and a few
 * weeks of a few people elsewhere.
 */
export function demoIntakeMetrics(context: DemoPageContext): IntakeMetricsView {
  const kind = boardKind(context);
  if (kind === "no-clerk") return emptyMetrics(context, false, NO_CLERK);
  // The ledger exists before the first canvas does: available, with nothing in it.
  if (kind === "unpublished") return emptyMetrics(context, true, null);

  const full = kind === "full";
  const seed = variantOf(context, "metrics", 97);
  const people = full ? [...PEOPLE] : Array.from({ length: 3 + (seed % 3) }, (_, index) => PEOPLE[(seed + index * 3) % PEOPLE.length]!);
  const counts = people.map((_, index) => (full ? REPORT_COUNTS[index]! : REPORT_COUNTS[index + REPORT_COUNTS.length - people.length]! + ((seed + index) % 4)));
  const total = counts.reduce((a, b) => a + b, 0);
  const weeks = full ? 12 : 4 + (seed % 4);
  const apps = full ? [...APPS] : APPS.slice(0, 2 + (seed % 3));

  // The ledger keys a reporter by an id and names them when it knew the name: both spellings are drawn.
  const byReporter = people.map((name, index) => metricsRow(name, counts[index]!, seed + index, index % 3 === 2 ? undefined : `${name[0]!.toUpperCase()}${name.slice(1)}`));
  const byApp = spread(total, apps.length, seed).map((reports, index) => metricsRow(apps[index]!, reports, seed + index + 3));
  // Oldest week first, as the clerk sorts them; the newest is the week of the request.
  const byWeek = spread(total, weeks, seed + 1).map((reports, index) => metricsRow(isoWeekOf(context.nowMs - (weeks - 1 - index) * WEEK_MS), reports, seed + index + 5));

  const participation = people.map((name, index): IntakeParticipationRow => {
    const reports = counts[index]!;
    // The quietest reporter of the showcase has a report with no date on it.
    const undated = full && index === people.length - 1;
    const last7Days = undated ? 0 : Math.min(reports, Math.max(0, 4 - index));
    return {
      key: name,
      ...(index % 3 === 2 ? {} : { label: `${name[0]!.toUpperCase()}${name.slice(1)}` }),
      reports,
      last7Days,
      last30Days: undated ? 0 : Math.min(reports, last7Days + Math.ceil(reports / 3)),
      lastReportAt: undated ? null : agoOf(context, (6 + index * index * 190) * MINUTE),
      activeWeeks: Math.min(weeks, Math.max(1, Math.ceil(reports / 3))),
    };
  });

  const confirmed = byReporter.reduce((sum, row) => sum + row.confirmed, 0);
  const correctedTickets = byReporter.reduce((sum, row) => sum + Math.round((row.overrideRate ?? 0) * row.confirmed), 0);
  const exact = confirmed - correctedTickets;

  const byField = PRECISION_FIELDS.slice(0, full ? PRECISION_FIELDS.length : 5).map((field, index): IntakePrecisionFieldRow => {
    // The last field of the showcase was never proposed by the clerk, so nothing confirms it.
    const proposed = full && index === PRECISION_FIELDS.length - 1 ? 0 : confirmed;
    const corrected = proposed === 0 ? 0 : Math.max(0, Math.floor(correctedTickets / (index + 1)) - (index % 2));
    return {
      field,
      confirmed: proposed,
      corrected,
      precision: proposed === 0 ? null : (proposed - corrected) / proposed,
      topChanges: CHANGES.filter((change) => change.field === field && corrected > 0).map(({ agent, human, count }) => ({ agent, human, count })),
    };
  });

  const precisionWeeks = spread(confirmed, weeks, seed + 2).map((weekConfirmed, index): IntakePrecisionWeekRow => {
    const weekCorrected = Math.min(weekConfirmed, Math.floor((weekConfirmed * (1 + ((seed + index) % 3))) / 6));
    const fields: [string, number][] = [
      ["priority", Math.ceil(weekCorrected / 2)],
      ["difficulty", Math.floor(weekCorrected / 2)],
      ["storyPoints", weekCorrected > 2 ? 1 : 0],
    ];
    return {
      week: isoWeekOf(context.nowMs - (weeks - 1 - index) * WEEK_MS),
      confirmed: weekConfirmed,
      exact: weekConfirmed - weekCorrected,
      precision: weekConfirmed === 0 ? null : (weekConfirmed - weekCorrected) / weekConfirmed,
      correctedByField: Object.fromEntries(fields.filter(([, count]) => count > 0)),
    };
  });

  const corrections = Array.from({ length: full ? 16 : 2 + (seed % 3) }, (_, index): IntakePrecisionCorrection => {
    const change = CHANGES[(seed + index) % CHANGES.length]!;
    const n = (full ? 145 : 20 + (seed % 60)) - index * 2;
    return {
      key: intakeKey(n),
      report: `reporte-${n}`,
      at: agoOf(context, (95 + index * index * 310) * MINUTE),
      // A correction made on the board itself, where the ledger has no name for who made it.
      by: index % 5 === 4 ? null : people[(index + 1) % people.length]!,
      field: change.field,
      agent: change.agent,
      human: change.human,
    };
  });

  return {
    v: 1,
    available: true,
    reason: null,
    loop: clerkOf(context),
    // The showcase's numbers are fresh; some projects' were last computed yesterday, which the page dates.
    generatedAt: agoOf(context, full || seed % 2 === 0 ? 3 * MINUTE : 26 * 60 * MINUTE),
    skippedLines: full ? 3 : seed % 2,
    modes: full ? { shadow: 6, quiet: 14, live: total - 20 } : { shadow: 0, quiet: seed % 3 === 0 ? 2 : 0, live: total - (seed % 3 === 0 ? 2 : 0) },
    byReporter,
    byApp,
    byWeek,
    participation,
    precision: { confirmed, exact, precision: confirmed === 0 ? null : exact / confirmed, byField, byWeek: precisionWeeks, corrections },
  };
}

/**
 * `GET /api/intake/session`: `local`, as the machine's own dashboard answers.
 * The demo is the local shell and has no password to ask for, so the metrics
 * open without the login form (whose POST the demo refuses anyway).
 */
export function demoIntakeSession(_context: DemoPageContext): IntakeSessionView {
  return { access: "local" };
}
