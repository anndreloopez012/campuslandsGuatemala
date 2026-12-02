<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import type { AcademyBlock, AcademyDetail, AcademyDiploma, AcademyEnrollment, AcademyPerson, AcademyProgram, AcademyTool, AcademyVideo, BlogAdminApi } from "../../../lib/blog-admin";
import AcademyAdmin from "../AcademyAdmin.vue";
import AcademyIcon from "./AcademyIcon.vue";
import DiplomaReplica from "./DiplomaReplica.vue";
import { DEFAULT_DIPLOMA_DESIGN, type DiplomaDesign } from "../../../lib/academy-diploma";
import { isGeneratedDiploma, type AcademyGenerateResult, type DiplomaSealConfig, type DiplomaSignatureConfig, type DiplomaSignatureState } from "../../../lib/blog-admin";
import { askConfirm, showCopy } from "../../../lib/dialogs";
import { startBusy, withBusy } from "../../../lib/busy";

const props = defineProps<{ api: BlogAdminApi; cmsUrl: string; workshopKey: string; program?: AcademyProgram }>();
const emit = defineEmits<{
  (e: "back"): void;
  (e: "users"): void;
  (e: "notice", message: string, type?: "success" | "error"): void;
}>();

const activeProgram = computed<AcademyProgram>(() => props.program || detail.value?.workshop?.program || "ai-academy");
const isCodeup = computed(() => activeProgram.value === "codeup");

type Tab = "bloques" | "estudiantes" | "diplomas" | "textos" | "sello" | "firma" | "herramientas" | "videos" | "publicacion" | "ajustes";
const tab = ref<Tab>("bloques");
const loading = ref(true);
const error = ref("");
const detail = ref<AcademyDetail | null>(null);
const busy = ref(false);

const say = (message: string, type: "success" | "error" = "success") => emit("notice", message, type);
const problem = (value: unknown, fallback: string) => (value instanceof Error ? value.message : fallback);

async function load(quiet = false) {
  if (!quiet) loading.value = true;
  error.value = "";
  try {
    detail.value = await props.api.academyWorkshop(props.workshopKey);
  } catch (value) {
    error.value = problem(value, "No se pudo cargar el taller.");
  } finally {
    loading.value = false;
  }
}

const workshop = computed(() => detail.value?.workshop);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "?";
const sizeLabel = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const dateLabel = (value?: string) => (value ? new Intl.DateTimeFormat("es-GT", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(value)) : "");
// Hoy en Guatemala (la fecha que lleva el diploma).
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Guatemala" }).format(new Date());

// ---------------------------------------------------------------- bloques
// Cada bloque es una edición del taller con su grupo de alumnos. El administrador define el avance
// eligiendo la sesión en la que va el bloque: sábado 2 de 4 = 50 %. Los sábados siguientes quedan con candado.
const blocks = computed<AcademyBlock[]>(() => detail.value?.blocks ?? []);
const blockName = (id?: number | null) => blocks.value.find((block) => block.id === id)?.name ?? "";
const newestBlock = computed(() => blocks.value[0]?.id ?? 0);
const blockForm = reactive({ name: "", startDate: "", totalSessions: 4 });
const blockOpen = ref(false);
const blockError = ref("");
const statusLabel = { "por-iniciar": "Por iniciar", "en-curso": "En curso", finalizado: "Finalizado" } as const;

function openBlock() {
  const month = new Intl.DateTimeFormat("es-GT", { month: "long", year: "numeric" }).format(new Date());
  Object.assign(blockForm, { name: `Bloque ${month}`, startDate: today(), totalSessions: 4 });
  blockError.value = "";
  blockOpen.value = true;
}

async function createBlock() {
  blockError.value = "";
  busy.value = true;
  try {
    await props.api.createBlock({ workshop: props.workshopKey, ...blockForm });
    blockOpen.value = false;
    say(`Bloque "${blockForm.name}" creado: inscribe a sus alumnos y avanza sus sesiones.`);
    await load(true);
  } catch (value) {
    blockError.value = problem(value, "No se pudo crear el bloque.");
  } finally {
    busy.value = false;
  }
}

async function patchBlock(block: AcademyBlock, change: Partial<Pick<AcademyBlock, "name" | "startDate" | "totalSessions" | "currentSession">>, message = "") {
  try {
    Object.assign(block, await props.api.updateBlock(block.id, change));
    if (message) say(message);
  } catch (value) {
    say(problem(value, "No se pudo actualizar el bloque."), "error");
  }
}

async function setSession(block: AcademyBlock, session: number) {
  const next = block.currentSession === session ? session - 1 : session;
  const label = next === 0 ? "sin iniciar" : `en el sábado ${next} de ${block.totalSessions}`;
  await patchBlock(block, { currentSession: next }, `${block.name} quedó ${label} (${Math.round((next / block.totalSessions) * 100)} %). Sus alumnos ya lo ven.`);
  // Al llegar al último sábado se ofrece emitir/cargar los diplomas del bloque.
  const pending = pendingOf(block.id);
  if (next === block.totalSessions && pending.length) {
    if (isCodeup.value) {
      if (await askConfirm({ title: `${block.name} terminó`, text: `Hay ${pending.length} ${pending.length === 1 ? "camper pendiente" : "campers pendientes"} de su diploma PDF del MINEDUC. ¿Ir a cargarlos ahora?`, confirmText: "Cargar PDFs" })) {
        listBlock.value = block.id;
        selectTab("diplomas");
      }
    } else if (await askConfirm({ title: `${block.name} terminó`, text: `¿Emitir ahora los diplomas de sus ${pending.length} ${pending.length === 1 ? "alumno" : "alumnos"} con fecha de hoy?`, confirmText: "Emitir diplomas" })) {
      await emitDiplomas(pending, today());
    }
  }
}

// Alumnos del bloque que aún no tienen diploma con PDF.
const pendingOf = (blockId: number) => (detail.value?.enrollments ?? [])
  .filter((item) => item.block?.id === blockId && !diplomaOf(item.student.id)?.file)
  .map((item) => item.student.id);

async function deleteBlock(block: AcademyBlock) {
  if (!await askConfirm({ title: `¿Eliminar "${block.name}"?`, text: "Sus videos y herramientas exclusivos pasarán a ser de todos los bloques.", confirmText: "Eliminar", tone: "danger" })) return;
  try {
    await props.api.removeBlock(block.id);
    say("Bloque eliminado.");
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudo eliminar."), "error");
  }
}

// ---------------------------------------------------------------- estudiantes
const allStudents = ref<AcademyPerson[]>([]);
const studentsLoaded = ref(false);
const enrollPick = ref(0);
const enrollBlock = ref(0);
const studentFilter = ref(0);
const visibleEnrollments = computed(() => (detail.value?.enrollments ?? []).filter((item) => !studentFilter.value || item.block?.id === studentFilter.value));
const enrolledIds = computed(() => new Set(detail.value?.enrollments.map((item) => item.student.id)));
const byName = (a: AcademyPerson, b: AcademyPerson) => a.fullName.localeCompare(b.fullName, "es");
const candidates = computed(() => allStudents.value.filter((person) => !enrolledIds.value.has(person.id) && !person.blocked).sort(byName));

async function loadStudents() {
  try {
    allStudents.value = (await props.api.academyUsers("student")).users;
  } catch (value) {
    say(problem(value, "No se pudo cargar la lista de estudiantes."), "error");
  } finally {
    studentsLoaded.value = true;
  }
}

async function enrollSelected() {
  if (!enrollPick.value) return;
  busy.value = true;
  try {
    await props.api.enroll({ workshop: props.workshopKey, students: [enrollPick.value], block: enrollBlock.value || newestBlock.value || undefined });
    const person = allStudents.value.find((item) => item.id === enrollPick.value);
    enrollPick.value = 0;
    say(`${person?.fullName ?? "Estudiante"} quedó inscrito en ${blockName(enrollBlock.value || newestBlock.value) || "el taller"}: ya ve su campus.`);
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudo inscribir."), "error");
  } finally {
    busy.value = false;
  }
}

async function updateEnrollment(item: AcademyEnrollment, change: { block?: number; status?: string }) {
  try {
    const updated = await props.api.updateEnrollment(item.id, change);
    if (change.status) item.status = change.status as AcademyEnrollment["status"];
    if (change.block) { item.block = updated.block ?? item.block; say(`${item.student.fullName} pasó a ${blockName(change.block)}.`); await load(true); }
  } catch (value) {
    say(problem(value, "No se pudo actualizar la inscripción."), "error");
  }
}

async function unenroll(item: AcademyEnrollment) {
  if (!await askConfirm({ title: `¿Quitar a ${item.student.fullName} de este taller?`, text: "Dejará de ver su contenido.", confirmText: "Quitar", tone: "danger" })) return;
  try {
    await props.api.removeEnrollment(item.id);
    say("Inscripción eliminada.");
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudo quitar la inscripción."), "error");
  }
}

// ---------------------------------------------------------------- diplomas
type DiplomaDraft = { id?: number; student: number; title: string; issuedAt: string; hours: number; skills: string; status: "emitido" | "revocado"; file: { id: number; name: string; size: number } | null; uploading: number | null };
const editing = ref<DiplomaDraft | null>(null);
const diplomaOf = (studentId: number) => detail.value?.diplomas.find((item) => item.studentId === studentId);

// ---------------------------------------------------------------- emisión automática con el diseño oficial
// Se eligen los estudiantes y la fecha; el CMS genera cada PDF con su nombre, el taller y las horas.
const auto = reactive({ block: 0, issuedAt: today(), skills: "", selected: [] as number[] });
const autoRunning = ref(false);
const autoResult = ref<AcademyGenerateResult | null>(null);
const autoCandidates = computed(() => (detail.value?.enrollments ?? [])
  .filter((item) => !auto.block || item.block?.id === auto.block)
  .map((item) => ({ enrollment: item, diploma: diplomaOf(item.student.id) })));
const pendingIds = computed(() => autoCandidates.value.filter((item) => !item.diploma?.file).map((item) => item.enrollment.student.id));
const selectPending = () => { auto.selected = [...pendingIds.value]; };
watch(() => [auto.block, detail.value?.diplomas.length, detail.value?.enrollments.length], selectPending);
// Código de ejemplo con el mismo formato que los reales (CLGT-TALLER-AAMM-XXXXXX); el real se asigna al emitir.
// El correlativo real lo asigna el CMS al emitir; aquí se muestra el siguiente número del taller.
const nextNumber = computed(() => Math.max(0, ...(detail.value?.diplomas ?? []).map((item) => item.number ?? 0)) + 1);
const sampleKey = Array.from(crypto.getRandomValues(new Uint8Array(3)), (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
const sampleId = computed(() => `CLGT-${(workshop.value?.code ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase()}-${auto.issuedAt.slice(2, 4)}${auto.issuedAt.slice(5, 7)}-${sampleKey}-${String(nextNumber.value).padStart(3, "0")}`);
// Se muestra al primer seleccionado; si no hay, al primer pendiente; si no, a cualquiera de la lista.
const previewPerson = computed(() => autoCandidates.value.find((item) => auto.selected.includes(item.enrollment.student.id))?.enrollment.student
  ?? autoCandidates.value.find((item) => !item.diploma?.file)?.enrollment.student
  ?? autoCandidates.value[0]?.enrollment.student ?? null);
// Si la persona mostrada ya tiene diploma, la vista previa enseña ese diploma tal cual se guardó (su fecha y su código),
// no uno de ejemplo con la fecha de hoy: al regenerar se conserva lo guardado.
const previewSaved = computed(() => (previewPerson.value ? diplomaOf(previewPerson.value.id) : undefined));
// Sello en la vista previa de Diplomas: el guardado, con el bloque del estudiante que se muestra.
const previewBlockName = computed(() => autoCandidates.value.find((item) => item.enrollment.student.id === previewPerson.value?.id)?.enrollment.block?.name
  || blocks.value[0]?.name || workshop.value?.code || "");
const autoSealSvg = ref("");
const autoSeal = computed(() => (detail.value?.diplomaSeal?.enabled && autoSealSvg.value
  ? { x: detail.value.diplomaSeal.x, y: detail.value.diplomaSeal.y, size: detail.value.diplomaSeal.size, svg: autoSealSvg.value }
  : null));
watch(() => [detail.value?.diplomaSeal, previewBlockName.value, isCodeup.value] as const, async ([seal, center, codeup]) => {
  if (codeup || !seal?.enabled || !center) { autoSealSvg.value = ""; return; }
  try {
    autoSealSvg.value = await props.api.sealSvg({ workshop: props.workshopKey, seal, centerText: center }, activeProgram.value);
  } catch {
    autoSealSvg.value = "";
  }
}, { immediate: true, deep: true });
const previewData = computed(() => {
  const saved = previewSaved.value;
  const credentialId = saved?.credentialId || sampleId.value;
  return {
    fullName: previewPerson.value?.fullName || "Nombre del estudiante",
    title: saved?.title || workshop.value?.title || "",
    hours: saved?.hours || workshop.value?.hours || 16,
    issuedAt: saved?.issuedAt || auto.issuedAt || today(),
    credentialId,
    verifyUrl: `${window.location.origin}/${isCodeup.value ? "codeup" : "ai-academy"}/diploma/${credentialId}/`,
  };
});

async function openPreview() {
  // Con diploma guardado se abre su PDF real; si no, el CMS genera una muestra con la fecha elegida.
  if (previewSaved.value?.file) {
    window.open(props.api.fileUrl({ url: (withSignature.value && previewSaved.value.file.signedUrl) || previewSaved.value.file.url }), "_blank", "noopener");
    return;
  }
  const win = window.open("", "_blank");
  try {
    const blob = await props.api.previewDiploma({ workshop: props.workshopKey, student: previewPerson.value?.id, issuedAt: auto.issuedAt, withSignature: withSignature.value });
    const url = URL.createObjectURL(blob);
    if (win) win.location.href = url; else window.location.assign(url);
  } catch (value) {
    win?.close();
    say(problem(value, "No se pudo generar la vista previa."), "error");
  }
}

async function emitDiplomas(students: number[], issuedAt = auto.issuedAt) {
  if (!students.length) return;
  autoRunning.value = true;
  autoResult.value = null;
  const wait = startBusy("Generando diplomas", `${students.length} ${students.length === 1 ? "diploma con el diseño oficial" : "diplomas con el diseño oficial"}…`);
  try {
    const result = await props.api.generateDiplomas({ workshop: props.workshopKey, students, issuedAt, skills: auto.skills });
    autoResult.value = result;
    const parts = [`${result.emitted} ${result.emitted === 1 ? "diploma emitido" : "diplomas emitidos"}`];
    if (result.updated) parts.push(`${result.updated} con PDF nuevo`);
    if (result.skipped) parts.push(`${result.skipped} ya tenían`);
    if (result.failed) parts.push(`${result.failed} con error`);
    say(`${parts.join(", ")}. Ya están en el campus de cada estudiante.`, result.failed ? "error" : "success");
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudieron emitir los diplomas."), "error");
  } finally {
    wait.done();
    autoRunning.value = false;
  }
}

async function runAuto() {
  const count = auto.selected.length;
  if (!count) return;
  if (!await askConfirm({ title: `¿Emitir ${count} ${count === 1 ? "diploma" : "diplomas"} con fecha ${dateLabel(auto.issuedAt)}?`, text: "Cada estudiante lo verá al instante en su campus.", confirmText: "Emitir" })) return;
  void emitDiplomas([...auto.selected]);
}

// ---------------------------------------------------------------- descargas
// Individual: enlace firmado de descarga. En conjunto: un ZIP con los PDF (todos, un bloque o los elegidos).
const listBlock = ref(0);
const picked = ref<number[]>([]);
const zipping = ref(false);
const listed = computed(() => (detail.value?.enrollments ?? []).filter((item) => !listBlock.value || item.block?.id === listBlock.value));
const downloadable = computed(() => listed.value.map((item) => diplomaOf(item.student.id)).filter((diploma): diploma is AcademyDiploma => Boolean(diploma?.file && diploma.status === "emitido")));
const allPicked = computed(() => downloadable.value.length > 0 && downloadable.value.every((diploma) => picked.value.includes(diploma.id)));
watch(listBlock, () => { picked.value = []; });

function togglePickAll() {
  picked.value = allPicked.value ? [] : downloadable.value.map((diploma) => diploma.id);
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function downloadZip() {
  const ids = picked.value.length ? [...picked.value] : downloadable.value.map((diploma) => diploma.id);
  if (!ids.length) return;
  zipping.value = true;
  const wait = startBusy("Preparando el ZIP", `${ids.length} ${ids.length === 1 ? "diploma" : "diplomas"}…`);
  try {
    const useSignature = !isCodeup.value && withSignature.value;
    const blob = await props.api.downloadDiplomasZip({ workshop: props.workshopKey, ids, signature: useSignature });
    const scope = picked.value.length ? "seleccion" : listBlock.value ? blockName(listBlock.value) : "todos";
    const progName = isCodeup.value ? "CodeUp" : "AI Academy";
    saveBlob(blob, `Diplomas ${progName} - ${workshop.value?.code ?? ""} - ${scope}${useSignature ? " - firmados" : ""} - ${today()}.zip`.replace(/[\\/:*?"<>|]+/g, ""));
    say(`${ids.length} ${ids.length === 1 ? "diploma descargado" : "diplomas descargados"} en un ZIP.`);
  } catch (value) {
    say(problem(value, "No se pudieron descargar los diplomas."), "error");
  } finally {
    wait.done();
    zipping.value = false;
  }
}

// Vuelve a generar los PDF (todos los listados o los elegidos) con el diseño y los textos vigentes,
// por ejemplo después de cambiar el firmante. Conserva el ID, la fecha y el título de cada diploma.
async function regenerateMany() {
  const targets = picked.value.length ? downloadable.value.filter((diploma) => picked.value.includes(diploma.id)) : downloadable.value;
  const students = targets.map((diploma) => diploma.studentId).filter((id): id is number => Boolean(id));
  if (!students.length) return;
  if (!await askConfirm({ title: `¿Regenerar ${students.length} ${students.length === 1 ? "diploma" : "diplomas"}?`, text: "Se vuelven a generar con el diseño y los textos actuales. Cada uno conserva su código y su fecha de emisión.", confirmText: "Regenerar" })) return;
  zipping.value = true;
  const wait = startBusy("Regenerando diplomas", `${students.length} ${students.length === 1 ? "diploma" : "diplomas"} con el diseño actual…`);
  try {
    const result = await props.api.generateDiplomas({ workshop: props.workshopKey, students, overwrite: true });
    say(`${result.updated} ${result.updated === 1 ? "diploma regenerado" : "diplomas regenerados"} con el diseño actual.`, result.failed ? "error" : "success");
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudieron regenerar los diplomas."), "error");
  } finally {
    wait.done();
    zipping.value = false;
  }
}

async function regenerate(diploma: AcademyDiploma) {
  const confirmed = isGeneratedDiploma(diploma)
    ? await askConfirm({ title: "¿Volver a generar el PDF?", text: "Se genera con los datos actuales: nombre, taller y fecha de emisión guardada.", confirmText: "Regenerar" })
    : await askConfirm({ title: "¿Reemplazar el PDF subido?", text: "Se sustituye por uno con el diseño oficial.", confirmText: "Reemplazar" });
  if (!confirmed) return;
  const wait = startBusy("Regenerando el diploma", diploma.credentialId);
  try {
    await props.api.regenerateDiploma(diploma.id);
    say("PDF del diploma generado con el diseño oficial.");
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudo generar el PDF."), "error");
  } finally {
    wait.done();
  }
}

// Emitir desde el taller: se elige al estudiante en un desplegable y se sube su PDF.
// Si aún no estaba inscrito, se inscribe en el mismo paso para que el diploma quede amarrado a su cuenta.
const issue = reactive({ student: 0, title: "", issuedAt: today(), hours: 16, skills: "", file: null as { id: number; name: string; size: number } | null, uploading: null as number | null });
const issueError = ref("");
const issueEnrolled = computed(() => (detail.value?.enrollments ?? []).map((item) => item.student).filter((person) => isCodeup.value || !diplomaOf(person.id)).sort(byName));
const issueOthers = computed(() => candidates.value);
const issueStudent = computed(() => allStudents.value.find((person) => person.id === issue.student) ?? detail.value?.enrollments.find((item) => item.student.id === issue.student)?.student);
const rowUploading = ref<number | null>(null);

function resetIssue() {
  Object.assign(issue, { student: 0, title: workshop.value?.title || "", issuedAt: today(), hours: workshop.value?.hours || 16, skills: "", file: null, uploading: null });
  issueError.value = "";
}

async function attachIssuePdf(file: File | undefined | null) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith(".pdf")) { issueError.value = "El diploma debe ser un PDF."; return; }
  issueError.value = "";
  issue.uploading = 0;
  const wait = startBusy("Subiendo el PDF", file.name);
  try {
    const uploaded = await props.api.uploadAcademyFile(file, "diploma", (value) => { issue.uploading = value; wait.update(`${file.name} · ${value}%`); });
    issue.file = { id: uploaded.id, name: uploaded.name, size: uploaded.size };
  } catch (value) {
    issueError.value = problem(value, "No se pudo subir el PDF.");
  } finally {
    wait.done();
    issue.uploading = null;
  }
}

async function issueDiploma() {
  issueError.value = "";
  if (!issue.student) { issueError.value = isCodeup.value ? "Elige al camper dueño del diploma PDF." : "Elige al estudiante dueño del diploma."; return; }
  if (!issue.file) { issueError.value = "Sube el PDF del diploma."; return; }
  busy.value = true;
  try {
    if (!enrolledIds.value.has(issue.student)) await props.api.enroll({ workshop: props.workshopKey, students: [issue.student], block: newestBlock.value || undefined });
    const existing = diplomaOf(issue.student);
    if (existing) {
      await props.api.saveDiploma({
        title: issue.title || existing.title,
        issuedAt: issue.issuedAt || existing.issuedAt,
        hours: issue.hours || existing.hours,
        skills: issue.skills || (existing.skills ?? []).join(", "),
        status: "emitido",
        file: issue.file.id,
      }, existing.id);
      say(`PDF del diploma actualizado para ${issueStudent.value?.fullName ?? "el estudiante"}.`);
    } else {
      await props.api.saveDiploma({
        workshop: props.workshopKey, student: issue.student, title: issue.title || workshop.value?.title, issuedAt: issue.issuedAt,
        hours: issue.hours, skills: issue.skills, status: "emitido", file: issue.file.id,
      });
      say(isCodeup.value
        ? `Diploma PDF cargado para ${issueStudent.value?.fullName ?? "el camper"}: ya aparece en su campus y enlace de verificación.`
        : `Diploma emitido a ${issueStudent.value?.fullName ?? "el estudiante"}: solo esa cuenta puede verlo y descargarlo.`);
    }
    resetIssue();
    await load(true);
  } catch (value) {
    issueError.value = problem(value, "No se pudo emitir el diploma.");
  } finally {
    busy.value = false;
  }
}

async function quickUploadRowPdf(student: AcademyPerson, file: File | undefined | null) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith(".pdf")) {
    say("El diploma del MINEDUC debe ser un archivo PDF.", "error");
    return;
  }
  rowUploading.value = student.id;
  const existing = diplomaOf(student.id);
  const wait = startBusy(existing ? "Reemplazando PDF del diploma" : "Subiendo diploma PDF", `${student.fullName} · ${file.name}`);
  try {
    const uploaded = await props.api.uploadAcademyFile(file, "diploma", (value) => {
      wait.update(`${student.fullName} · ${value}%`);
    });
    if (existing) {
      await props.api.saveDiploma({ file: uploaded.id, status: "emitido" }, existing.id);
      say(`PDF reemplazado para ${student.fullName}.`);
    } else {
      await props.api.saveDiploma({
        workshop: props.workshopKey,
        student: student.id,
        title: workshop.value?.title || "",
        issuedAt: bulkIssuedAt.value || today(),
        hours: workshop.value?.hours || 160,
        skills: "",
        status: "emitido",
        file: uploaded.id,
      });
      say(`Diploma PDF cargado para ${student.fullName}. Ya lo ve en su campus.`);
    }
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudo cargar el PDF del diploma."), "error");
  } finally {
    wait.done();
    rowUploading.value = null;
  }
}
const issuedCount = computed(() => detail.value?.diplomas.filter((item) => item.status === "emitido").length ?? 0);

function startDiploma(student: AcademyPerson, diploma?: AcademyDiploma) {
  editing.value = {
    id: diploma?.id,
    student: student.id,
    title: diploma?.title || workshop.value?.title || "",
    issuedAt: diploma?.issuedAt || today(),
    hours: diploma?.hours || workshop.value?.hours || 16,
    skills: (diploma?.skills ?? []).join(", "),
    status: diploma?.status || "emitido",
    file: diploma?.file ? { id: diploma.file.id, name: diploma.file.name, size: diploma.file.size } : null,
    uploading: null,
  };
}

async function attachDiplomaPdf(file: File | undefined | null) {
  const draft = editing.value;
  if (!draft || !file) return;
  if (!file.name.toLowerCase().endsWith(".pdf")) return say("El diploma debe ser un PDF.", "error");
  draft.uploading = 0;
  const wait = startBusy("Subiendo el PDF", file.name);
  try {
    const uploaded = await props.api.uploadAcademyFile(file, "diploma", (value) => { draft.uploading = value; wait.update(`${file.name} · ${value}%`); });
    draft.file = { id: uploaded.id, name: uploaded.name, size: uploaded.size };
  } catch (value) {
    say(problem(value, "No se pudo subir el PDF."), "error");
  } finally {
    wait.done();
    draft.uploading = null;
  }
}

async function saveDiploma() {
  const draft = editing.value;
  if (!draft) return;
  busy.value = true;
  try {
    await props.api.saveDiploma({
      workshop: props.workshopKey, student: draft.student, title: draft.title, issuedAt: draft.issuedAt,
      hours: draft.hours, skills: draft.skills, status: draft.status, file: draft.file?.id ?? null,
    }, draft.id);
    editing.value = null;
    say(draft.id ? "Diploma actualizado." : "Diploma emitido: el estudiante ya lo ve en su campus.");
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudo guardar el diploma."), "error");
  } finally {
    busy.value = false;
  }
}

async function toggleRevoke(diploma: AcademyDiploma) {
  const next = diploma.status === "emitido" ? "revocado" : "emitido";
  if (next === "revocado" && !await askConfirm({ title: "¿Revocar este diploma?", text: "La página de verificación lo mostrará como revocado.", confirmText: "Revocar", tone: "danger" })) return;
  try {
    await props.api.saveDiploma({ status: next }, diploma.id);
    diploma.status = next;
    say(next === "revocado" ? "Diploma revocado." : "Diploma reactivado.");
  } catch (value) {
    say(problem(value, "No se pudo cambiar el estado."), "error");
  }
}

async function deleteDiploma(diploma: AcademyDiploma) {
  if (!await askConfirm({ title: "¿Eliminar el diploma y su PDF?", text: "El enlace de verificación dejará de existir.", confirmText: "Eliminar", tone: "danger" })) return;
  try {
    await props.api.removeDiploma(diploma.id);
    say("Diploma eliminado.");
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudo eliminar."), "error");
  }
}

const verifyUrl = (diploma: AcademyDiploma) => `${window.location.origin}/${isCodeup.value ? "codeup" : "ai-academy"}/diploma/${diploma.credentialId}/`;
async function copy(textValue: string, message: string) {
  try { await navigator.clipboard.writeText(textValue); } catch { await showCopy({ title: "Copia el enlace", value: textValue }); return; }
  say(message);
}

// Carga masiva: cada PDF se asigna al estudiante cuyo correo o nombre aparece en el nombre del archivo,
// y permite elegir o corregir manualmente al estudiante en cada fila (útil para archivos con código o CUI del MINEDUC).
type BulkPdfEntry = { file: File; studentId: number; state: "pendiente" | "subiendo" | "listo" | "error"; message?: string };
const bulk = ref<BulkPdfEntry[]>([]);
const bulkOver = ref(false);
const bulkIssuedAt = ref(today());
const bulkStudents = computed(() => (detail.value?.enrollments ?? []).map((item) => item.student).sort(byName));
const bulkStudentName = (id: number) => bulkStudents.value.find((person) => person.id === id)?.fullName ?? "";
const bulkReadyCount = computed(() => bulk.value.filter((item) => item.studentId > 0 && item.state === "pendiente").length);
const normalize = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function matchStudent(fileName: string) {
  const name = normalize(fileName.replace(/\.pdf$/i, ""));
  return detail.value?.enrollments.map((item) => item.student).find((student) => {
    const local = normalize(student.email.split("@")[0]);
    const full = normalize(student.fullName);
    return (local && name.includes(local)) || (full && name.includes(full)) || (full && full.split(" ").length > 1 && full.split(" ").every((part) => name.includes(part)));
  }) ?? null;
}
function addBulk(files: FileList | File[] | null | undefined) {
  bulkOver.value = false;
  let skipped = 0;
  for (const file of Array.from(files ?? [])) {
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      skipped += 1;
      continue;
    }
    const matched = matchStudent(file.name);
    bulk.value.push({ file, studentId: matched?.id ?? 0, state: "pendiente" });
  }
  if (skipped) say(`Se omitieron ${skipped} ${skipped === 1 ? "archivo que no era PDF" : "archivos que no eran PDF"}.`, "error");
}
function removeBulk(index: number) {
  bulk.value.splice(index, 1);
}
async function runBulk() {
  busy.value = true;
  const queue = bulk.value.filter((entry) => entry.studentId > 0 && entry.state === "pendiente");
  const wait = startBusy("Subiendo diplomas PDF", `0 de ${queue.length}`);
  let done = 0;
  for (const item of queue) {
    item.state = "subiendo";
    wait.update(`${++done} de ${queue.length} · ${item.file.name}`);
    try {
      const uploaded = await props.api.uploadAcademyFile(item.file, "diploma");
      const existing = diplomaOf(item.studentId);
      await props.api.saveDiploma(existing
        ? { file: uploaded.id, status: "emitido" }
        : { workshop: props.workshopKey, student: item.studentId, title: workshop.value?.title, issuedAt: bulkIssuedAt.value || today(), hours: workshop.value?.hours, file: uploaded.id }, existing?.id);
      item.state = "listo";
    } catch (value) {
      item.state = "error";
      item.message = problem(value, "No se pudo subir el PDF.");
    }
  }
  wait.done();
  busy.value = false;
  const ready = bulk.value.filter((entry) => entry.state === "listo").length;
  say(`${ready} ${ready === 1 ? "diploma PDF cargado" : "diplomas PDF cargados"} en lote.`);
  await load(true);
}

// ---------------------------------------------------------------- herramientas
const toolForm = reactive({ id: 0, title: "", url: "", category: "", description: "", block: 0 });
const toolOpen = ref(false);
const favicon = (url: string) => { try { return `https://www.google.com/s2/favicons?sz=64&domain=${new URL(url).hostname}`; } catch { return ""; } };
function editTool(tool?: AcademyTool) {
  Object.assign(toolForm, tool ? { id: tool.id, title: tool.title, url: tool.url, category: tool.category, description: tool.description, block: tool.block?.id ?? 0 } : { id: 0, title: "", url: "", category: "", description: "", block: 0 });
  toolOpen.value = true;
}
async function saveTool() {
  busy.value = true;
  try {
    await props.api.saveTool({ ...toolForm, workshop: props.workshopKey }, toolForm.id || undefined);
    toolOpen.value = false;
    say(toolForm.id ? "Herramienta actualizada." : "Herramienta agregada.");
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudo guardar la herramienta."), "error");
  } finally {
    busy.value = false;
  }
}
async function deleteTool(tool: AcademyTool) {
  if (!await askConfirm({ title: `¿Quitar "${tool.title}"?`, confirmText: "Quitar", tone: "danger" })) return;
  await props.api.removeTool(tool.id).catch((value) => say(problem(value, "No se pudo quitar."), "error"));
  await load(true);
}
async function move(kind: "tools" | "videos", list: { id: number }[], index: number, step: number) {
  const target = index + step;
  if (target < 0 || target >= list.length) return;
  const ids = list.map((item) => item.id);
  [ids[index], ids[target]] = [ids[target], ids[index]];
  await props.api.reorderAcademy(kind, ids).catch((value) => say(problem(value, "No se pudo reordenar."), "error"));
  await load(true);
}

// ---------------------------------------------------------------- videos
const videoForm = reactive({ id: 0, block: 0, title: "", description: "", session: 1 as number | null, source: "archivo" as "archivo" | "enlace", externalUrl: "", durationSeconds: 0, file: null as { id: number; name: string; size: number } | null });
const videoOpen = ref(false);
const videoUpload = ref<number | null>(null);
const videoOver = ref(false);
const maxSessions = computed(() => Math.max(4, ...blocks.value.map((block) => block.totalSessions)));
const sessions = computed(() => {
  const groups = new Map<string, AcademyVideo[]>();
  // Sábados en orden y el material complementario al final, como lo ve el alumno.
  for (const video of [...(detail.value?.videos ?? [])].sort((x, y) => (x.session ?? 99) - (y.session ?? 99))) {
    const key = video.session ? `Sábado ${video.session}` : "Material complementario";
    groups.set(key, [...(groups.get(key) ?? []), video]);
  }
  return [...groups.entries()];
});
const duration = (seconds?: number | null) => (seconds ? `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}` : "");

function editVideo(video?: AcademyVideo) {
  Object.assign(videoForm, video
    ? { id: video.id, block: video.block?.id ?? 0, title: video.title, description: video.description, session: video.session, source: video.source, externalUrl: video.externalUrl, durationSeconds: video.durationSeconds ?? 0, file: video.file ? { id: video.file.id, name: video.file.name, size: video.file.size } : null }
    : { id: 0, block: 0, title: "", description: "", session: 1, source: "archivo", externalUrl: "", durationSeconds: 0, file: null });
  videoOpen.value = true;
}

function readDuration(file: File) {
  return new Promise<number>((resolve) => {
    const probe = document.createElement("video");
    const url = URL.createObjectURL(file);
    probe.preload = "metadata";
    probe.onloadedmetadata = () => { resolve(Number.isFinite(probe.duration) ? Math.round(probe.duration) : 0); URL.revokeObjectURL(url); };
    probe.onerror = () => { resolve(0); URL.revokeObjectURL(url); };
    probe.src = url;
  });
}

async function attachVideo(file: File | undefined | null) {
  videoOver.value = false;
  if (!file) return;
  if (!/\.(mp4|webm|mov)$/i.test(file.name)) return say("Sube un video MP4, WebM o MOV.", "error");
  if (!videoForm.title) videoForm.title = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
  videoForm.durationSeconds = await readDuration(file);
  videoUpload.value = 0;
  const wait = startBusy("Subiendo el video", file.name);
  try {
    const uploaded = await props.api.uploadAcademyFile(file, "video", (value) => { videoUpload.value = value; wait.update(`${file.name} · ${value}%`); });
    videoForm.file = { id: uploaded.id, name: uploaded.name, size: uploaded.size };
  } catch (value) {
    say(problem(value, "No se pudo subir el video."), "error");
  } finally {
    wait.done();
    videoUpload.value = null;
  }
}

async function saveVideo() {
  busy.value = true;
  try {
    await props.api.saveVideo({ ...videoForm, file: videoForm.file?.id ?? null, workshop: props.workshopKey }, videoForm.id || undefined);
    videoOpen.value = false;
    say(videoForm.id ? "Video actualizado." : "Video publicado en el campus.");
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudo guardar el video."), "error");
  } finally {
    busy.value = false;
  }
}

async function deleteVideo(video: AcademyVideo) {
  if (!await askConfirm({ title: `¿Eliminar "${video.title}"?`, text: "También se borra el archivo y el progreso de los estudiantes.", confirmText: "Eliminar", tone: "danger" })) return;
  await props.api.removeVideo(video.id).catch((value) => say(problem(value, "No se pudo eliminar."), "error"));
  await load(true);
}

// ---------------------------------------------------------------- ajustes
const settings = reactive({ title: "", code: "", accent: "#7A3CFF", description: "", hours: 16, isPublic: true });
function fillSettings() {
  if (workshop.value) Object.assign(settings, { title: workshop.value.title, code: workshop.value.code, accent: workshop.value.accent, description: workshop.value.description, hours: workshop.value.hours, isPublic: workshop.value.isPublic });
}
async function saveSettings() {
  busy.value = true;
  try {
    await props.api.updateAcademyWorkshop(props.workshopKey, { ...settings });
    say("Ajustes del taller guardados.");
    await load(true);
  } catch (value) {
    say(problem(value, "No se pudieron guardar los ajustes."), "error");
  } finally {
    busy.value = false;
  }
}

// ---------------------------------------------------------------- textos del diploma
// Son los mismos para todos los talleres. La vista previa cambia mientras se escribe; el PDF real se
// puede revisar antes de guardar. Al guardar se ofrece aplicar los textos a los diplomas ya emitidos.
const DESIGN_FIELDS: { key: keyof DiplomaDesign; label: string; hint: string }[] = [
  { key: "intro", label: "Frase de apertura", hint: "Va arriba del nombre del estudiante." },
  { key: "credentialLabel", label: "Etiqueta del número de credencial", hint: "Va antes del código, por ejemplo CLGT-IA01-2610-95561C." },
  { key: "courseLabel", label: "Frase antes del nombre del taller", hint: "Va justo arriba del nombre del taller." },
  { key: "issuerLine", label: "Línea del emisor", hint: "Quién emite el diploma." },
  { key: "placeLine", label: "Línea de la sede", hint: "Debajo va la fecha de emisión." },
  { key: "signer", label: "Nombre de quien firma", hint: "Va bajo la línea de firma." },
  { key: "signerRole", label: "Cargo de quien firma", hint: "Va debajo del nombre de quien firma." },
];
const designForm = reactive<DiplomaDesign>({ ...DEFAULT_DIPLOMA_DESIGN });
const designSaved = ref<DiplomaDesign>({ ...DEFAULT_DIPLOMA_DESIGN });
const designLoaded = ref(false);
const designSaving = ref(false);
const designDirty = computed(() => DESIGN_FIELDS.some(({ key }) => designForm[key].trim() !== designSaved.value[key]));
const designPreview = computed(() => ({ ...previewData.value, issuedAt: today() }));

async function loadDesign() {
  try {
    const result = await props.api.diplomaDesign(activeProgram.value);
    Object.assign(designForm, result.design);
    designSaved.value = { ...result.design };
    designLoaded.value = true;
  } catch (value) {
    say(problem(value, "No se pudieron cargar los textos del diploma."), "error");
  }
}

async function saveDesign() {
  designSaving.value = true;
  try {
    const result = await props.api.saveDiplomaDesign({ ...designForm }, activeProgram.value);
    Object.assign(designForm, result.design);
    designSaved.value = { ...result.design };
    if (detail.value) detail.value.diplomaDesign = { ...result.design };
    say("Textos del diploma guardados. Los diplomas nuevos ya salen así.");
    if (await askConfirm({ title: "¿Aplicar los textos a los diplomas ya emitidos?", text: "Se regeneran los de todos los talleres de este programa. Conservan su código y su fecha de emisión.", confirmText: "Aplicar a todos", cancelText: "Solo a los nuevos" })) {
      const regenerated = await withBusy("Aplicando los textos a los diplomas emitidos", () => props.api.regenerateAllDiplomas(activeProgram.value), "Se regeneran los PDF…");
      say(`${regenerated.updated} ${regenerated.updated === 1 ? "diploma actualizado" : "diplomas actualizados"} con los textos nuevos.`, regenerated.failed ? "error" : "success");
      await load(true);
    }
  } catch (value) {
    say(problem(value, "No se pudieron guardar los textos."), "error");
  } finally {
    designSaving.value = false;
  }
}

function resetDesign() {
  Object.assign(designForm, DEFAULT_DIPLOMA_DESIGN);
}

async function previewDesign() {
  const win = window.open("", "_blank");
  try {
    const blob = await props.api.previewDiploma({ workshop: props.workshopKey, student: previewPerson.value?.id, design: { ...designForm } });
    const url = URL.createObjectURL(blob);
    if (win) win.location.href = url; else window.location.assign(url);
  } catch (value) {
    win?.close();
    say(problem(value, "No se pudo generar la vista previa."), "error");
  }
}

// ---------------------------------------------------------------- sello
// El sello es el mismo para todos los talleres. Se arrastra sobre el diploma y su posición se guarda en
// puntos PDF, así que donde se ve es donde se imprime. El dibujo lo hace el CMS y se pide al cambiar los textos.
const SEAL_FALLBACK: DiplomaSealConfig = { enabled: false, topText: "AI ACADEMY", bottomText: "CAMPUSLANDS GUATEMALA", x: 596, y: 150, size: 132, rotation: -8, wear: 55 };
const sealForm = reactive<DiplomaSealConfig>({ ...SEAL_FALLBACK });
const sealSaved = ref<DiplomaSealConfig>({ ...SEAL_FALLBACK });
const sealDefaults = ref<DiplomaSealConfig>({ ...SEAL_FALLBACK });
const sealLoaded = ref(false);
const sealSaving = ref(false);
const sealDrawing = ref(false);
const sealSvg = ref("");
const sealKeys = Object.keys(SEAL_FALLBACK) as (keyof DiplomaSealConfig)[];
const sealDirty = computed(() => sealKeys.some((key) => String(sealForm[key]).trim() !== String(sealSaved.value[key])));
const sealCenter = computed(() => blocks.value[0]?.name || workshop.value?.code || "");
const sealPreview = computed(() => (sealForm.enabled && sealSvg.value ? { x: sealForm.x, y: sealForm.y, size: sealForm.size, svg: sealSvg.value } : null));
let sealTimer = 0;

async function drawSeal() {
  sealDrawing.value = true;
  try {
    sealSvg.value = await props.api.sealSvg({ workshop: props.workshopKey, seal: { topText: sealForm.topText, bottomText: sealForm.bottomText, rotation: sealForm.rotation, wear: sealForm.wear }, centerText: sealCenter.value }, activeProgram.value);
  } catch (value) {
    say(problem(value, "No se pudo dibujar el sello."), "error");
  } finally {
    sealDrawing.value = false;
  }
}

function scheduleSeal() {
  window.clearTimeout(sealTimer);
  sealTimer = window.setTimeout(drawSeal, 250);
}
// Se redibuja al cambiar los textos, la inclinación, el desgaste o el nombre del bloque (texto del centro).
watch(() => [sealForm.topText, sealForm.bottomText, sealForm.rotation, sealForm.wear, sealCenter.value], () => { if (sealLoaded.value) scheduleSeal(); });
onBeforeUnmount(() => window.clearTimeout(sealTimer));

async function loadSeal() {
  try {
    const result = await props.api.diplomaSeal(activeProgram.value);
    Object.assign(sealForm, result.seal);
    sealSaved.value = { ...result.seal };
    sealDefaults.value = { ...result.defaults };
    sealLoaded.value = true;
    await drawSeal();
  } catch (value) {
    say(problem(value, "No se pudo cargar el sello."), "error");
  }
}

function moveSeal(position: { x: number; y: number }) {
  sealForm.x = position.x;
  sealForm.y = position.y;
}

function placeSeal(where: "derecha" | "izquierda") {
  const half = sealForm.size / 2;
  sealForm.x = where === "derecha" ? Math.min(792 - half, 596) : Math.max(half, 196);
  sealForm.y = Math.max(half, 150);
}

function resetSeal() {
  const keep = sealForm.enabled;
  Object.assign(sealForm, sealDefaults.value, { enabled: keep });
}

async function saveSeal() {
  sealSaving.value = true;
  try {
    const result = await props.api.saveDiplomaSeal({ ...sealForm }, activeProgram.value);
    Object.assign(sealForm, result.seal);
    sealSaved.value = { ...result.seal };
    if (detail.value) detail.value.diplomaSeal = { ...result.seal };
    say(result.seal.enabled ? "Sello guardado. Los diplomas nuevos ya salen con él." : "Sello guardado. Los diplomas nuevos saldrán sin sello.");
    if (await askConfirm({ title: `¿Aplicar el ${result.seal.enabled ? "sello" : "cambio"} a los diplomas ya emitidos?`, text: "Se regeneran los de todos los talleres de este programa. Conservan su código y su fecha de emisión.", confirmText: "Aplicar a todos", cancelText: "Solo a los nuevos" })) {
      const regenerated = await withBusy("Aplicando el sello a los diplomas emitidos", () => props.api.regenerateAllDiplomas(activeProgram.value), "Se regeneran los PDF…");
      say(`${regenerated.updated} ${regenerated.updated === 1 ? "diploma actualizado" : "diplomas actualizados"}.`, regenerated.failed ? "error" : "success");
      await load(true);
    }
  } catch (value) {
    say(problem(value, "No se pudo guardar el sello."), "error");
  } finally {
    sealSaving.value = false;
  }
}

async function previewSealPdf() {
  const win = window.open("", "_blank");
  try {
    const blob = await props.api.previewDiploma({ workshop: props.workshopKey, student: previewPerson.value?.id, seal: { ...sealForm } });
    const url = URL.createObjectURL(blob);
    if (win) win.location.href = url; else window.location.assign(url);
  } catch (value) {
    win?.close();
    say(problem(value, "No se pudo generar la vista previa."), "error");
  }
}

// ---------------------------------------------------------------- firma
// Una imagen PNG de la firma, igual para todos los talleres. Va en la versión digital del diploma (campus y
// verificación). El PDF guardado nunca la lleva: se estampa al descargar solo si se pide (casilla «Con firma»
// del administrador, o la opción para el estudiante). Se arrastra sobre el diploma como el sello.
const SIGNATURE_FALLBACK: DiplomaSignatureConfig = { enabled: false, x: 396, y: 136, width: 150, rotation: 0, studentDownload: false };
const signatureKeys = Object.keys(SIGNATURE_FALLBACK) as (keyof DiplomaSignatureConfig)[];
const signatureForm = reactive<DiplomaSignatureConfig>({ ...SIGNATURE_FALLBACK });
const signatureSaved = ref<DiplomaSignatureConfig>({ ...SIGNATURE_FALLBACK });
const signatureDefaults = ref<DiplomaSignatureConfig>({ ...SIGNATURE_FALLBACK });
const signatureImage = ref<{ url: string; width: number | null; height: number | null } | null>(null);
const signatureLoaded = ref(false);
const signatureSaving = ref(false);
const signatureUploading = ref(false);
const signatureDirty = computed(() => signatureKeys.some((key) => String(signatureForm[key]) !== String(signatureSaved.value[key])));
const signaturePreview = computed(() => (signatureForm.enabled && signatureImage.value ? { x: signatureForm.x, y: signatureForm.y, width: signatureForm.width, rotation: signatureForm.rotation, url: signatureImage.value.url } : null));
// La firma guardada (la que ven los alumnos y la verificación): se muestra en la vista previa de Diplomas.
const savedSignature = computed(() => {
  const saved = detail.value?.diplomaSignature;
  return saved?.enabled && saved.hasImage && saved.imageUrl ? { x: saved.x, y: saved.y, width: saved.width, rotation: saved.rotation, url: props.api.fileUrl({ url: saved.imageUrl }) } : null;
});
const signatureReady = computed(() => Boolean(savedSignature.value));
// Descargas del administrador con la firma estampada (casilla de la barra de descargas).
const withSignature = ref(false);

// La imagen se pide con la sesión del panel (la ruta pública solo la sirve si la firma está activada y guardada),
// así se ve al instante al subirla. Se guarda como objeto local y se libera al reemplazarla.
let signatureImageVersion = "";
async function applySignature(result: { signature: DiplomaSignatureState; defaults: DiplomaSignatureConfig }) {
  const config = Object.fromEntries(signatureKeys.map((key) => [key, result.signature[key]])) as DiplomaSignatureConfig;
  Object.assign(signatureForm, config);
  signatureSaved.value = { ...config };
  signatureDefaults.value = { ...result.defaults };
  if (detail.value) detail.value.diplomaSignature = { ...result.signature };
  const version = result.signature.hasImage && result.signature.imageUrl ? result.signature.imageUrl.split("v=")[1]?.split("&")[0] || "1" : "";
  if (version === signatureImageVersion) return;
  if (signatureImage.value?.url.startsWith("blob:")) URL.revokeObjectURL(signatureImage.value.url);
  signatureImageVersion = version;
  signatureImage.value = version
    ? { url: await props.api.diplomaSignatureImage(version, activeProgram.value), width: result.signature.imageWidth, height: result.signature.imageHeight }
    : null;
}

async function loadSignature() {
  try {
    await applySignature(await props.api.diplomaSignature(activeProgram.value));
    signatureLoaded.value = true;
  } catch (value) {
    say(problem(value, "No se pudo cargar la firma."), "error");
  }
}

async function uploadSignature(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  if (!/\.png$/i.test(file.name)) { input.value = ""; return say("La firma debe ser una imagen PNG con fondo transparente.", "error"); }
  signatureUploading.value = true;
  const wait = startBusy("Subiendo la firma", file.name);
  try {
    await applySignature(await props.api.uploadDiplomaSignature(file, activeProgram.value));
    if (!signatureForm.enabled) signatureForm.enabled = true;
    say("Firma subida. Colócala sobre el diploma y guarda.");
  } catch (value) {
    say(problem(value, "No se pudo subir la firma."), "error");
  } finally {
    wait.done();
    signatureUploading.value = false;
    input.value = "";
  }
}

async function removeSignatureImage() {
  if (!await askConfirm({ title: "¿Quitar la imagen de la firma?", text: "El diploma dejará de mostrar la firma en el campus y en la verificación.", confirmText: "Quitar", tone: "danger" })) return;
  try {
    await applySignature(await props.api.removeDiplomaSignature(activeProgram.value));
    say("Imagen de la firma eliminada.");
  } catch (value) {
    say(problem(value, "No se pudo quitar la firma."), "error");
  }
}

function moveSignature(position: { x: number; y: number }) {
  signatureForm.x = position.x;
  signatureForm.y = position.y;
}

// Centrada sobre la línea de firma del diseño (de x 304 a 488, en y 117).
function placeSignature() {
  signatureForm.x = 396;
  signatureForm.y = 136;
}

function resetSignature() {
  Object.assign(signatureForm, signatureDefaults.value, { enabled: signatureForm.enabled, studentDownload: signatureForm.studentDownload });
}

function straightenSignature() {
  signatureForm.rotation = 0;
}

async function saveSignature() {
  signatureSaving.value = true;
  try {
    await applySignature(await props.api.saveDiplomaSignature({ ...signatureForm }, activeProgram.value));
    say(signatureForm.enabled
      ? (signatureImage.value ? "Firma guardada. Ya se ve en el campus y en la página de verificación." : "Firma guardada. Sube la imagen PNG para que se muestre.")
      : "Firma guardada. Los diplomas se muestran sin firma.");
  } catch (value) {
    say(problem(value, "No se pudo guardar la firma."), "error");
  } finally {
    signatureSaving.value = false;
  }
}

async function previewSignaturePdf() {
  const win = window.open("", "_blank");
  try {
    const blob = await props.api.previewDiploma({ workshop: props.workshopKey, student: previewPerson.value?.id, signature: { ...signatureForm } });
    const url = URL.createObjectURL(blob);
    if (win) win.location.href = url; else window.location.assign(url);
  } catch (value) {
    win?.close();
    say(problem(value, "No se pudo generar la vista previa."), "error");
  }
}

function selectTab(next: Tab) {
  tab.value = next;
  if (next === "ajustes") fillSettings();
  if (next === "textos" && !designLoaded.value) void loadDesign();
  if (next === "sello" && !sealLoaded.value) void loadSeal();
  if (next === "firma" && !signatureLoaded.value) void loadSignature();
  if (next === "diplomas" && !issue.title) resetIssue();
}

onMounted(async () => {
  await Promise.all([load(), loadStudents()]);
  resetIssue();
});
</script>

<template>
  <section class="ac detail" :style="{ '--accent': workshop?.accent || (isCodeup ? '#2CAAFF' : '#7A3CFF') }">
    <button type="button" class="link-action detail__back" @click="emit('back')">← {{ isCodeup ? "Todos los módulos CodeUp" : "Todos los talleres" }}</button>

    <div v-if="loading" class="state"><i aria-hidden="true"></i><p>Cargando {{ isCodeup ? "el módulo" : "el taller" }}…</p></div>
    <div v-else-if="error || !detail || !workshop" class="state"><p class="error">{{ error || "No se encontró el registro." }}</p></div>

    <template v-else>
      <header class="hero">
        <span class="hero__orb" aria-hidden="true"></span>
        <div class="hero__copy">
          <div class="hero__chips">
            <span class="chip">{{ workshop.code }}</span>
            <span class="chip" :class="workshop.isPublic ? 'chip--soft' : 'chip--warn'">{{ workshop.isPublic ? (isCodeup ? "Módulo activo" : "Público en la web") : "Solo campus" }}</span>
            <span class="chip chip--soft">{{ workshop.hours }} horas</span>
          </div>
          <h1>{{ workshop.title }}</h1>
          <p>{{ workshop.description || "Agrega una descripción en Ajustes." }}</p>
        </div>
        <dl class="hero__stats">
          <div><dt>{{ detail.enrollments.length }}</dt><dd>{{ isCodeup ? "campers" : "estudiantes" }}</dd></div>
          <div><dt>{{ issuedCount }}</dt><dd>diplomas</dd></div>
          <div><dt>{{ detail.tools.length }}</dt><dd>{{ isCodeup ? "entregables" : "herramientas" }}</dd></div>
          <div><dt>{{ detail.videos.length }}</dt><dd>videos</dd></div>
        </dl>
      </header>

      <nav class="tabs" aria-label="Secciones del taller">
        <button v-for="item in ([['bloques', isCodeup ? 'Cohortes / Bloques' : 'Bloques'], ['estudiantes', isCodeup ? 'Campers' : 'Estudiantes'], ['diplomas', isCodeup ? 'Diplomas (PDF)' : 'Diplomas'], ...(isCodeup ? [] : [['textos', 'Textos del diploma'], ['sello', 'Sello'], ['firma', 'Firma']] as [Tab, string][]), ['herramientas', isCodeup ? 'Entregables y recursos' : 'Herramientas'], ['videos', 'Videos'], ...(isCodeup ? [] : [['publicacion', 'Publicación web']] as [Tab, string][]), ['ajustes', 'Ajustes']] as [Tab, string][])" :key="item[0]" type="button" :class="{ active: tab === item[0] }" @click="selectTab(item[0])">{{ item[1] }}</button>
      </nav>

      <!-- BLOQUES -->
      <section v-if="tab === 'bloques'" class="panel">
        <div class="panel__head">
          <div><h3>Bloques del taller</h3><p>Cada vez que impartes el taller es un bloque con sus propios alumnos. Toca el sábado en el que va cada bloque: así defines su avance y qué clases tiene habilitadas.</p></div>
          <button type="button" class="primary-action" @click="openBlock">+ Nuevo bloque</button>
        </div>
        <div v-if="!blocks.length" class="empty"><b><AcademyIcon name="orbita" :size="26" /></b><strong>Aún no hay bloques</strong>Crea el primero, por ejemplo "Bloque octubre 2026".</div>
        <div v-else class="blocks">
          <article v-for="block in blocks" :key="block.id" class="block" :class="`block--${block.status}`">
            <header class="block__head">
              <div>
                <input class="block__name" :value="block.name" maxlength="80" aria-label="Nombre del bloque" @change="patchBlock(block, { name: ($event.target as HTMLInputElement).value }, 'Nombre actualizado.')" />
                <span class="block__meta">
                  <span class="chip" :class="block.status === 'finalizado' ? 'chip--ok' : block.status === 'en-curso' ? 'chip--soft' : 'chip--warn'">{{ statusLabel[block.status] }}</span>
                  {{ block.students ?? 0 }} {{ block.students === 1 ? "alumno" : "alumnos" }}
                  <template v-if="block.startDate"> · inicia {{ dateLabel(block.startDate) }}</template>
                </span>
              </div>
              <div class="block__pct"><b>{{ block.progress }}%</b><small>avance</small></div>
            </header>
            <div class="block__bar" aria-hidden="true"><i :style="{ width: `${block.progress}%` }"></i></div>
            <div class="block__sessions" role="group" :aria-label="`Sesión actual de ${block.name}`">
              <button v-for="number in block.totalSessions" :key="number" type="button" class="block__session" :class="{ done: number <= block.currentSession, now: number === block.currentSession }" :aria-pressed="number <= block.currentSession" @click="setSession(block, number)">
                <AcademyIcon v-if="number <= block.currentSession" name="check" :size="14" />
                <span>Sábado {{ number }}</span>
              </button>
            </div>
            <footer class="block__foot">
              <label>Inicio<input type="date" class="mini-input" :value="block.startDate" @change="patchBlock(block, { startDate: ($event.target as HTMLInputElement).value }, 'Fecha actualizada.')" /></label>
              <label>Sesiones<select class="mini-input" :value="block.totalSessions" @change="patchBlock(block, { totalSessions: Number(($event.target as HTMLSelectElement).value) }, 'Número de sesiones actualizado.')"><option v-for="number in 12" :key="number" :value="number">{{ number }}</option></select></label>
              <button type="button" class="ghost-action ghost-action--small" @click="studentFilter = block.id; selectTab('estudiantes')">Ver alumnos</button>
              <button v-if="block.status === 'finalizado' && pendingOf(block.id).length && isCodeup" type="button" class="primary-action primary-action--small" @click="listBlock = block.id; selectTab('diplomas')">Cargar {{ pendingOf(block.id).length }} diplomas PDF</button>
              <button v-else-if="block.status === 'finalizado' && pendingOf(block.id).length" type="button" class="primary-action primary-action--small" :disabled="autoRunning" @click="emitDiplomas(pendingOf(block.id), today())">Emitir {{ pendingOf(block.id).length }} diplomas</button>
              <button type="button" class="ghost-action ghost-action--small ghost-action--danger" :disabled="Boolean(block.students)" :title="block.students ? 'Mueve a sus alumnos a otro bloque para eliminarlo' : ''" @click="deleteBlock(block)">Eliminar</button>
            </footer>
          </article>
        </div>
      </section>

      <!-- ESTUDIANTES -->
      <section v-else-if="tab === 'estudiantes'" class="panel">
        <div class="panel__head">
          <div><h3>Estudiantes inscritos</h3><p>Solo ellos verán los diplomas, herramientas y videos de este taller.</p></div>
        </div>
        <form class="enroll" @submit.prevent="enrollSelected">
          <label class="field enroll__who">Estudiante
            <select v-model.number="enrollPick" :disabled="!candidates.length" aria-label="Estudiante a inscribir">
              <option :value="0">{{ !studentsLoaded ? "Cargando estudiantes…" : candidates.length ? "Elige un estudiante" : "Todos los estudiantes ya están inscritos" }}</option>
              <option v-for="person in candidates" :key="person.id" :value="person.id">{{ person.fullName }} · {{ person.email }}</option>
            </select>
          </label>
          <label class="field enroll__cohort">Bloque
            <select v-model.number="enrollBlock" aria-label="Bloque">
              <option :value="0">{{ blocks.length ? `${blocks[0].name} (el más reciente)` : "Se crea Bloque 1" }}</option>
              <option v-for="block in blocks.slice(1)" :key="block.id" :value="block.id">{{ block.name }}</option>
            </select>
          </label>
          <button type="submit" class="primary-action" :disabled="busy || !enrollPick">Inscribir</button>
          <button type="button" class="link-action enroll__new" @click="emit('users')">+ Crear estudiante en Usuarios</button>
        </form>
        <div v-if="blocks.length > 1" class="seg block-filter" role="group" aria-label="Filtrar por bloque">
          <button type="button" :class="{ active: !studentFilter }" @click="studentFilter = 0">Todos <i>{{ detail.enrollments.length }}</i></button>
          <button v-for="block in blocks" :key="block.id" type="button" :class="{ active: studentFilter === block.id }" @click="studentFilter = block.id">{{ block.name }} <i>{{ block.students ?? 0 }}</i></button>
        </div>
        <div v-if="!detail.enrollments.length" class="empty"><b><AcademyIcon name="estudiantes" :size="26" /></b><strong>Aún no hay estudiantes</strong>Elige uno en el desplegable de arriba para inscribirlo.</div>
        <div v-else class="rows">
          <div v-for="item in visibleEnrollments" :key="item.id" class="row">
            <span class="avatar">{{ initials(item.student.fullName) }}</span>
            <div class="row__main">
              <strong>{{ item.student.fullName }} <span v-if="item.student.blocked" class="chip chip--bad">Bloqueado</span></strong>
              <span>{{ item.student.email }}</span>
            </div>
            <div class="row__actions">
              <select class="mini-input" :value="item.block?.id" aria-label="Bloque" @change="updateEnrollment(item, { block: Number(($event.target as HTMLSelectElement).value) })">
                <option v-for="block in blocks" :key="block.id" :value="block.id">{{ block.name }}</option>
              </select>
              <select class="mini-input" :value="item.status" aria-label="Estado" @change="updateEnrollment(item, { status: ($event.target as HTMLSelectElement).value })">
                <option value="inscrito">Inscrito</option><option value="en-curso">En curso</option><option value="completado">Completado</option>
              </select>
              <button type="button" class="ghost-action ghost-action--small ghost-action--danger" @click="unenroll(item)">Quitar</button>
            </div>
          </div>
        </div>
      </section>

      <!-- DIPLOMAS -->
      <template v-else-if="tab === 'diplomas'">
        <!-- CODEUP: CARGA DIRECTA DE DIPLOMAS PDF OFICIALES DEL MINEDUC -->
        <template v-if="isCodeup">
          <section class="panel">
            <div class="panel__head">
              <div>
                <h3>Cargar diplomas PDF oficiales (MINEDUC)</h3>
                <p>En CodeUp no generamos plantillas: carga el PDF oficial entregado por el MINEDUC para cada camper (uno por uno o en lote arrastrando varios archivos).</p>
              </div>
              <span class="chip chip--soft">{{ downloadable.length }} / {{ detail.enrollments.length }} con PDF</span>
            </div>

            <form class="issue" @submit.prevent="issueDiploma">
              <label class="field">Camper
                <select v-model.number="issue.student" aria-label="Camper dueño del diploma">
                  <option :value="0">{{ !studentsLoaded ? "Cargando campers…" : issueEnrolled.length || issueOthers.length ? "Elige al camper" : "No hay campers: créalos en Usuarios" }}</option>
                  <optgroup v-if="issueEnrolled.length" label="Inscritos en este módulo">
                    <option v-for="person in issueEnrolled" :key="person.id" :value="person.id">
                      {{ person.fullName }} · {{ person.email }}{{ diplomaOf(person.id)?.file ? " (reemplazar PDF)" : "" }}
                    </option>
                  </optgroup>
                  <optgroup v-if="issueOthers.length" :label="`Sin inscribir (se inscribe en ${blocks[0]?.name ?? 'Bloque 1'})`">
                    <option v-for="person in issueOthers" :key="person.id" :value="person.id">{{ person.fullName }} · {{ person.email }}</option>
                  </optgroup>
                </select>
              </label>
              <div class="field">PDF del diploma (MINEDUC)
                <div v-if="issue.uploading !== null" class="file-tile"><span class="file-tile__icon">PDF</span><div><strong>Subiendo… {{ issue.uploading }}%</strong><span class="progress"><i :style="{ width: `${issue.uploading}%` }"></i></span></div></div>
                <div v-else-if="issue.file" class="file-tile">
                  <span class="file-tile__icon">PDF</span>
                  <div><strong>{{ issue.file.name }}</strong><span>{{ sizeLabel(issue.file.size) }}</span></div>
                  <button type="button" class="ghost-action ghost-action--small ghost-action--danger" @click="issue.file = null">Quitar</button>
                </div>
                <label v-else class="drop drop--compact" @dragover.prevent @drop.prevent="attachIssuePdf($event.dataTransfer?.files?.[0])">
                  <input type="file" accept="application/pdf,.pdf" @change="attachIssuePdf(($event.target as HTMLInputElement).files?.[0])" />
                  <span class="drop__icon" aria-hidden="true"><AcademyIcon name="subir" /></span>
                  <strong>Arrastra el PDF del MINEDUC o <u>elígelo</u></strong>
                  <small>Solo PDF · se guarda original, sin modificar ni estampar.</small>
                </label>
              </div>
              <label class="field">Título del diploma<input v-model="issue.title" maxlength="160" /></label>
              <div class="grid-2">
                <label class="field">Fecha de emisión<input v-model="issue.issuedAt" type="date" required /></label>
                <label class="field">Horas<input v-model.number="issue.hours" type="number" min="1" max="400" /></label>
              </div>
              <label class="field issue__wide">Competencias (opcional)<input v-model="issue.skills" placeholder="Fullstack, JavaScript, Node.js, Bases de Datos" /><small>Separadas por comas. Aparecen en el campus y en la verificación pública.</small></label>
              <p v-if="issueError" class="error issue__wide">{{ issueError }}</p>
              <div class="form-actions issue__wide">
                <button type="button" class="ghost-action" @click="resetIssue">Limpiar</button>
                <button type="submit" class="primary-action" :disabled="busy || issue.uploading !== null || !issue.student || !issue.file">
                  {{ busy ? "Guardando PDF…" : issue.student && diplomaOf(issue.student) ? "Reemplazar diploma PDF" : "Subir y asignar PDF" }}
                </button>
              </div>
            </form>

            <div v-if="detail.enrollments.length" class="manual__bulk manual__bulk--open">
              <div class="panel__head">
                <div>
                  <h3>Carga masiva de PDFs del MINEDUC</h3>
                  <p>Arrastra varios PDFs a la vez. Si el nombre del archivo contiene el nombre o correo del camper se empareja solo; si viene con código o CUI, selecciona al camper en su desplegable.</p>
                </div>
                <label class="bulk-date">
                  <span>Fecha para nuevos</span>
                  <input v-model="bulkIssuedAt" type="date" class="mini-input" />
                </label>
              </div>
              <label class="drop" :class="{ 'drop--over': bulkOver }" @dragover.prevent="bulkOver = true" @dragleave.prevent="bulkOver = false" @drop.prevent="addBulk($event.dataTransfer?.files)">
                <input type="file" accept="application/pdf,.pdf" multiple @change="addBulk(($event.target as HTMLInputElement).files)" />
                <span class="drop__icon" aria-hidden="true"><AcademyIcon name="subir" /></span>
                <strong>Arrastra todos los PDFs del MINEDUC aquí o <u>elígelos</u></strong>
                <small>Puedes seleccionar decenas de PDFs a la vez · solo formato .pdf</small>
              </label>
              <div v-if="bulk.length" class="rows" style="margin-top: 14px">
                <div v-for="(item, index) in bulk" :key="index" class="row row--bulk">
                  <span class="file-tile__icon">PDF</span>
                  <div class="row__main">
                    <strong>{{ item.file.name }}</strong>
                    <span>{{ sizeLabel(item.file.size) }}{{ item.studentId ? ` · asignado a ${bulkStudentName(item.studentId)}` : " · elige el camper en el selector" }}</span>
                  </div>
                  <select
                    v-model.number="item.studentId"
                    class="mini-input bulk-select"
                    :disabled="item.state === 'subiendo' || item.state === 'listo'"
                    :aria-label="`Asignar camper para ${item.file.name}`"
                  >
                    <option :value="0">Elegir camper…</option>
                    <option v-for="person in bulkStudents" :key="person.id" :value="person.id">
                      {{ person.fullName }}{{ diplomaOf(person.id)?.file ? " (reemplazar PDF)" : "" }}
                    </option>
                  </select>
                  <div class="row__actions">
                    <span class="chip" :class="{ 'chip--ok': item.state === 'listo', 'chip--bad': item.state === 'error' || !item.studentId, 'chip--soft': item.state === 'pendiente' && item.studentId, 'chip--warn': item.state === 'subiendo' }">
                      {{ item.state === "listo" ? "Cargado" : item.state === "error" ? item.message : item.state === "subiendo" ? "Subiendo…" : item.studentId ? "Listo" : "Sin camper" }}
                    </span>
                    <button v-if="item.state !== 'subiendo'" type="button" class="ghost-action ghost-action--small ghost-action--danger" title="Quitar de la cola" @click="removeBulk(index)">×</button>
                  </div>
                </div>
                <div class="form-actions">
                  <button type="button" class="ghost-action" @click="bulk = []">Limpiar cola</button>
                  <button type="button" class="primary-action" :disabled="busy || !bulkReadyCount" @click="runBulk">
                    Subir y asignar {{ bulkReadyCount }} {{ bulkReadyCount === 1 ? "diploma PDF" : "diplomas PDF" }}
                  </button>
                </div>
              </div>
            </div>
          </section>

          <section class="panel">
            <div class="panel__head">
              <div>
                <h3>Diplomas PDF de los campers</h3>
                <p>Sube o reemplaza el PDF del MINEDUC directamente en la fila de cada camper. Al cargarlo, aparece de inmediato en su campus y en su enlace público de verificación.</p>
              </div>
            </div>
            <div v-if="detail.enrollments.length" class="dl-bar">
              <label class="dl-bar__all"><input type="checkbox" :checked="allPicked" :disabled="!downloadable.length" @change="togglePickAll" /> Seleccionar todos</label>
              <select v-if="blocks.length > 1" v-model.number="listBlock" class="mini-input dl-bar__block" aria-label="Filtrar por cohorte">
                <option :value="0">Todas las cohortes</option>
                <option v-for="block in blocks" :key="block.id" :value="block.id">{{ block.name }}</option>
              </select>
              <span class="dl-bar__count">{{ downloadable.length }} {{ downloadable.length === 1 ? "PDF cargado" : "PDFs cargados" }} de {{ listed.length }}</span>
              <button type="button" class="primary-action primary-action--small dl-bar__zip dl-bar__regen" :disabled="zipping || !downloadable.length" @click="downloadZip">
                <AcademyIcon name="bajar" :size="15" />
                {{ zipping ? "Preparando ZIP…" : picked.length ? `Descargar seleccionados (${picked.length})` : `Descargar todos en ZIP (${downloadable.length})` }}
              </button>
            </div>
            <div v-if="!detail.enrollments.length" class="empty"><b><AcademyIcon name="diploma" :size="26" /></b><strong>Aún no hay campers inscritos</strong>Inscríbelos en la pestaña Campers o usa el formulario de arriba.</div>
            <div v-else class="rows">
              <div v-for="item in listed" :key="item.id" class="row row--pickable" :class="{ 'row--picked': diplomaOf(item.student.id) && picked.includes(diplomaOf(item.student.id)!.id) }">
                <input v-if="diplomaOf(item.student.id)?.file && diplomaOf(item.student.id)!.status === 'emitido'" v-model="picked" class="row__pick" type="checkbox" :value="diplomaOf(item.student.id)!.id" :aria-label="`Elegir el diploma de ${item.student.fullName}`" />
                <span v-else class="row__pick row__pick--empty" aria-hidden="true"></span>
                <span class="avatar">{{ initials(item.student.fullName) }}</span>
                <div class="row__main">
                  <strong>{{ item.student.fullName }}</strong>
                  <span v-if="diplomaOf(item.student.id)">
                    <span class="chip" :class="diplomaOf(item.student.id)!.status === 'emitido' ? 'chip--ok' : 'chip--bad'">{{ diplomaOf(item.student.id)!.status === "emitido" ? "PDF cargado" : "Revocado" }}</span>
                    <b v-if="diplomaOf(item.student.id)!.number" class="row__num">N.º {{ String(diplomaOf(item.student.id)!.number).padStart(3, "0") }}</b>
                    {{ diplomaOf(item.student.id)!.credentialId }} · {{ dateLabel(diplomaOf(item.student.id)!.issuedAt) }}{{ diplomaOf(item.student.id)!.file ? ` · ${diplomaOf(item.student.id)!.file!.name}` : " · sin archivo PDF" }}
                  </span>
                  <span v-else>Pendiente de cargar PDF del MINEDUC</span>
                </div>
                <div class="row__actions">
                  <template v-if="diplomaOf(item.student.id)">
                    <template v-if="diplomaOf(item.student.id)!.file">
                      <a class="ghost-action ghost-action--small" :href="api.fileUrl({ url: diplomaOf(item.student.id)!.file!.url })" target="_blank" rel="noopener">Ver PDF</a>
                      <a class="ghost-action ghost-action--small" :href="api.fileUrl({ url: diplomaOf(item.student.id)!.file!.downloadUrl || diplomaOf(item.student.id)!.file!.url })" download>Descargar</a>
                    </template>
                    <label class="ghost-action ghost-action--small row-pdf-upload" :class="{ 'is-busy': rowUploading === item.student.id }">
                      <input type="file" accept="application/pdf,.pdf" :disabled="rowUploading === item.student.id" @change="quickUploadRowPdf(item.student, ($event.target as HTMLInputElement).files?.[0]); ($event.target as HTMLInputElement).value = ''" />
                      {{ rowUploading === item.student.id ? "Subiendo…" : diplomaOf(item.student.id)!.file ? "Reemplazar PDF" : "Subir PDF" }}
                    </label>
                    <button type="button" class="ghost-action ghost-action--small" @click="copy(verifyUrl(diplomaOf(item.student.id)!), 'Enlace de verificación copiado.')">Verificación</button>
                    <button type="button" class="ghost-action ghost-action--small" @click="startDiploma(item.student, diplomaOf(item.student.id))">Editar</button>
                    <button type="button" class="ghost-action ghost-action--small" @click="toggleRevoke(diplomaOf(item.student.id)!)">{{ diplomaOf(item.student.id)!.status === "emitido" ? "Revocar" : "Reactivar" }}</button>
                    <button type="button" class="ghost-action ghost-action--small ghost-action--danger" @click="deleteDiploma(diplomaOf(item.student.id)!)">Eliminar</button>
                  </template>
                  <label v-else class="primary-action primary-action--small row-pdf-upload" :class="{ 'is-busy': rowUploading === item.student.id }">
                    <input type="file" accept="application/pdf,.pdf" :disabled="rowUploading === item.student.id" @change="quickUploadRowPdf(item.student, ($event.target as HTMLInputElement).files?.[0]); ($event.target as HTMLInputElement).value = ''" />
                    <AcademyIcon name="subir" :size="14" />
                    {{ rowUploading === item.student.id ? "Subiendo…" : "Subir PDF" }}
                  </label>
                </div>
              </div>
            </div>
          </section>
        </template>

        <!-- AI ACADEMY: EMISIÓN AUTOMÁTICA CON PLANTILLA OFICIAL + OPCIÓN MANUAL -->
        <template v-else>
        <section class="panel">
          <div class="panel__head">
            <div><h3>Emitir diplomas automáticamente</h3><p>Elige a quién y la fecha: cada diploma se genera con el diseño oficial, el nombre del estudiante y el taller, y queda en su campus listo para descargar y agregar a LinkedIn.</p></div>
          </div>
          <div class="auto">
            <div class="auto__stage">
              <DiplomaReplica :data="previewData" :design="detail.diplomaDesign" :seal="autoSeal" :signature="savedSignature" />
              <div class="auto__stage-foot">
                <span v-if="previewSaved"><AcademyIcon name="diploma" :size="13" /> Diploma emitido · {{ previewPerson?.fullName }} · {{ dateLabel(previewSaved.issuedAt) }}</span>
                <span v-else><AcademyIcon name="destello" :size="13" fill /> Vista previa en vivo · {{ previewPerson ? previewPerson.fullName : "ejemplo" }}</span>
                <button type="button" class="ghost-action ghost-action--small" @click="openPreview">{{ previewSaved?.file ? "Abrir su PDF ↗" : "Ver el PDF real ↗" }}</button>
              </div>
            </div>
            <form class="auto__form" @submit.prevent="runAuto">
              <div class="grid-2">
                <label class="field">Bloque
                  <select v-model.number="auto.block">
                    <option :value="0">Todos los bloques</option>
                    <option v-for="block in blocks" :key="block.id" :value="block.id">{{ block.name }} · {{ block.progress }}%</option>
                  </select>
                </label>
                <label class="field">Fecha de emisión<input v-model="auto.issuedAt" type="date" required /><small>Solo para los diplomas nuevos. Al regenerar, cada diploma conserva la fecha con la que se emitió.</small></label>
              </div>
              <label class="field">Competencias (opcional)<input v-model="auto.skills" placeholder="Prompts, Agentes, Automatización" /><small>Se muestran en el campus junto al diploma.</small></label>
              <div class="auto__head">
                <strong>Estudiantes</strong>
                <span><button type="button" class="link-action" @click="selectPending">Pendientes ({{ pendingIds.length }})</button> · <button type="button" class="link-action" @click="auto.selected = []">Ninguno</button></span>
              </div>
              <div class="auto__list">
                <label v-for="item in autoCandidates" :key="item.enrollment.id" class="auto__item" :class="{ active: auto.selected.includes(item.enrollment.student.id), done: item.diploma?.file }">
                  <input v-model="auto.selected" type="checkbox" :value="item.enrollment.student.id" :disabled="Boolean(item.diploma?.file)" />
                  <span class="avatar">{{ initials(item.enrollment.student.fullName) }}</span>
                  <span class="auto__who"><strong>{{ item.enrollment.student.fullName }}</strong><small>{{ item.enrollment.block?.name || "Sin bloque" }}</small></span>
                  <span class="chip" :class="item.diploma?.file ? 'chip--ok' : item.diploma ? 'chip--warn' : 'chip--soft'">{{ item.diploma?.file ? "Ya tiene diploma" : item.diploma ? "Sin PDF" : "Pendiente" }}</span>
                </label>
                <p v-if="!autoCandidates.length" class="auto__empty">No hay estudiantes {{ auto.block ? "en este bloque" : "inscritos" }}. Inscríbelos en la pestaña Estudiantes.</p>
              </div>
              <div v-if="autoResult" class="auto__result" role="status">
                <span class="chip chip--ok">{{ autoResult.emitted }} emitidos</span>
                <span v-if="autoResult.updated" class="chip chip--soft">{{ autoResult.updated }} con PDF nuevo</span>
                <span v-if="autoResult.skipped" class="chip chip--warn">{{ autoResult.skipped }} omitidos</span>
                <span v-if="autoResult.failed" class="chip chip--bad">{{ autoResult.failed }} con error</span>
              </div>
              <div class="form-actions">
                <button type="submit" class="primary-action" :disabled="autoRunning || !auto.selected.length">{{ autoRunning ? "Generando diplomas…" : `Generar y emitir ${auto.selected.length} ${auto.selected.length === 1 ? "diploma" : "diplomas"}` }}</button>
              </div>
            </form>
          </div>
        </section>

        <section class="panel">
          <div class="panel__head">
            <div><h3>Diplomas del taller</h3><p>Cada diploma lleva un identificador verificable y un botón para agregarlo a LinkedIn.</p></div>
          </div>
          <div v-if="detail.enrollments.length" class="dl-bar">
            <label class="dl-bar__all"><input type="checkbox" :checked="allPicked" :disabled="!downloadable.length" @change="togglePickAll" /> Seleccionar todos</label>
            <select v-if="blocks.length > 1" v-model.number="listBlock" class="mini-input dl-bar__block" aria-label="Filtrar por bloque">
              <option :value="0">Todos los bloques</option>
              <option v-for="block in blocks" :key="block.id" :value="block.id">{{ block.name }}</option>
            </select>
            <span class="dl-bar__count">{{ downloadable.length }} {{ downloadable.length === 1 ? "diploma emitido" : "diplomas emitidos" }}</span>
            <label v-if="signatureReady" class="dl-bar__sig" title="Estampa la firma en los PDF que se descargan o se abren desde aquí"><input v-model="withSignature" type="checkbox" /> Con firma</label>
            <button type="button" class="ghost-action ghost-action--small dl-bar__regen" :disabled="zipping || !downloadable.length" @click="regenerateMany">{{ picked.length ? `Regenerar seleccionados (${picked.length})` : "Regenerar todos" }}</button>
            <button type="button" class="primary-action primary-action--small dl-bar__zip" :disabled="zipping || !downloadable.length" @click="downloadZip">
              <AcademyIcon name="bajar" :size="15" />
              {{ zipping ? "Preparando ZIP…" : picked.length ? `Descargar seleccionados (${picked.length})` : `Descargar todos (${downloadable.length})` }}
            </button>
          </div>
          <div v-if="!detail.enrollments.length" class="empty"><b><AcademyIcon name="diploma" :size="26" /></b><strong>Aún no hay diplomas</strong>Emítelos con el panel de arriba.</div>
          <div v-else class="rows">
            <div v-for="item in listed" :key="item.id" class="row row--pickable" :class="{ 'row--picked': diplomaOf(item.student.id) && picked.includes(diplomaOf(item.student.id)!.id) }">
              <input v-if="diplomaOf(item.student.id)?.file && diplomaOf(item.student.id)!.status === 'emitido'" v-model="picked" class="row__pick" type="checkbox" :value="diplomaOf(item.student.id)!.id" :aria-label="`Elegir el diploma de ${item.student.fullName}`" />
              <span v-else class="row__pick row__pick--empty" aria-hidden="true"></span>
              <span class="avatar">{{ initials(item.student.fullName) }}</span>
              <div class="row__main">
                <strong>{{ item.student.fullName }}</strong>
                <span v-if="diplomaOf(item.student.id)">
                  <span class="chip" :class="diplomaOf(item.student.id)!.status === 'emitido' ? 'chip--ok' : 'chip--bad'">{{ diplomaOf(item.student.id)!.status === "emitido" ? "Emitido" : "Revocado" }}</span>
                  <b v-if="diplomaOf(item.student.id)!.number" class="row__num">N.º {{ String(diplomaOf(item.student.id)!.number).padStart(3, "0") }}</b>
                  {{ diplomaOf(item.student.id)!.credentialId }} · {{ dateLabel(diplomaOf(item.student.id)!.issuedAt) }}{{ diplomaOf(item.student.id)!.file ? (isGeneratedDiploma(diplomaOf(item.student.id)!) ? " · diseño oficial" : " · PDF subido") : " · sin PDF" }}
                </span>
                <span v-else>Sin diploma todavía</span>
              </div>
              <div class="row__actions">
                <template v-if="diplomaOf(item.student.id)">
                  <template v-if="diplomaOf(item.student.id)!.file">
                    <a class="ghost-action ghost-action--small" :href="api.fileUrl({ url: (withSignature && diplomaOf(item.student.id)!.file!.signedUrl) || diplomaOf(item.student.id)!.file!.url })" target="_blank" rel="noopener">Ver</a>
                    <a class="ghost-action ghost-action--small" :href="api.fileUrl({ url: (withSignature && diplomaOf(item.student.id)!.file!.signedDownloadUrl) || diplomaOf(item.student.id)!.file!.downloadUrl || diplomaOf(item.student.id)!.file!.url })" download>Descargar</a>
                  </template>
                  <button type="button" class="ghost-action ghost-action--small" @click="regenerate(diplomaOf(item.student.id)!)">{{ isGeneratedDiploma(diplomaOf(item.student.id)!) ? "Regenerar" : "Usar diseño oficial" }}</button>
                  <button type="button" class="ghost-action ghost-action--small" @click="copy(verifyUrl(diplomaOf(item.student.id)!), 'Enlace de verificación copiado.')">Verificación</button>
                  <button type="button" class="ghost-action ghost-action--small" @click="startDiploma(item.student, diplomaOf(item.student.id))">Editar</button>
                  <button type="button" class="ghost-action ghost-action--small" @click="toggleRevoke(diplomaOf(item.student.id)!)">{{ diplomaOf(item.student.id)!.status === "emitido" ? "Revocar" : "Reactivar" }}</button>
                  <button type="button" class="ghost-action ghost-action--small ghost-action--danger" @click="deleteDiploma(diplomaOf(item.student.id)!)">Eliminar</button>
                </template>
                <button v-else type="button" class="primary-action" :disabled="autoRunning" @click="emitDiplomas([item.student.id])">Emitir diploma</button>
              </div>
            </div>
          </div>
        </section>

        <details class="panel manual">
          <summary class="manual__summary"><span><strong>¿Ya tienes el PDF hecho? Súbelo a mano</strong><small>Para diplomas especiales con otro diseño: elige al estudiante y sube su archivo, o arrastra varios a la vez.</small></span><AcademyIcon name="subir" :size="18" /></summary>
          <form class="issue" @submit.prevent="issueDiploma">
            <label class="field">Estudiante
              <select v-model.number="issue.student" aria-label="Estudiante dueño del diploma">
                <option :value="0">{{ !studentsLoaded ? "Cargando estudiantes…" : issueEnrolled.length || issueOthers.length ? "Elige al estudiante" : "No hay estudiantes: créalos en Usuarios" }}</option>
                <optgroup v-if="issueEnrolled.length" label="Inscritos en este taller">
                  <option v-for="person in issueEnrolled" :key="person.id" :value="person.id">{{ person.fullName }} · {{ person.email }}</option>
                </optgroup>
                <optgroup v-if="issueOthers.length" :label="`Sin inscribir (se inscribe en ${blocks[0]?.name ?? 'Bloque 1'})`">
                  <option v-for="person in issueOthers" :key="person.id" :value="person.id">{{ person.fullName }} · {{ person.email }}</option>
                </optgroup>
              </select>
            </label>
            <div class="field">Diploma en PDF
              <div v-if="issue.uploading !== null" class="file-tile"><span class="file-tile__icon">PDF</span><div><strong>Subiendo… {{ issue.uploading }}%</strong><span class="progress"><i :style="{ width: `${issue.uploading}%` }"></i></span></div></div>
              <div v-else-if="issue.file" class="file-tile">
                <span class="file-tile__icon">PDF</span>
                <div><strong>{{ issue.file.name }}</strong><span>{{ sizeLabel(issue.file.size) }}</span></div>
                <button type="button" class="ghost-action ghost-action--small ghost-action--danger" @click="issue.file = null">Quitar</button>
              </div>
              <label v-else class="drop drop--compact" @dragover.prevent @drop.prevent="attachIssuePdf($event.dataTransfer?.files?.[0])">
                <input type="file" accept="application/pdf,.pdf" @change="attachIssuePdf(($event.target as HTMLInputElement).files?.[0])" />
                <span class="drop__icon" aria-hidden="true"><AcademyIcon name="subir" /></span>
                <strong>Arrastra el PDF o <u>elígelo</u></strong>
                <small>Queda privado: solo el dueño puede abrirlo.</small>
              </label>
            </div>
            <label class="field">Título de la credencial<input v-model="issue.title" maxlength="160" /></label>
            <div class="grid-2">
              <label class="field">Fecha de emisión<input v-model="issue.issuedAt" type="date" required /></label>
              <label class="field">Horas<input v-model.number="issue.hours" type="number" min="1" max="400" /></label>
            </div>
            <label class="field issue__wide">Competencias<input v-model="issue.skills" placeholder="Prompts, Agentes, Automatización" /><small>Separadas por comas. Aparecen en el diploma digital.</small></label>
            <p v-if="issueError" class="error issue__wide">{{ issueError }}</p>
            <div class="form-actions issue__wide">
              <button type="button" class="ghost-action" @click="resetIssue">Limpiar</button>
              <button type="submit" class="primary-action" :disabled="busy || issue.uploading !== null || !issue.student || !issue.file">{{ busy ? "Emitiendo…" : "Emitir diploma" }}</button>
            </div>
          </form>

          <div v-if="detail.enrollments.length" class="manual__bulk">
            <div class="panel__head"><div><h3>Carga masiva</h3><p>Arrastra varios PDF: se asignan solos si el nombre del archivo contiene el correo o el nombre completo del estudiante.</p></div></div>
          <label class="drop" :class="{ 'drop--over': bulkOver }" @dragover.prevent="bulkOver = true" @dragleave.prevent="bulkOver = false" @drop.prevent="addBulk($event.dataTransfer?.files)">
            <input type="file" accept="application/pdf,.pdf" multiple @change="addBulk(($event.target as HTMLInputElement).files)" />
            <span class="drop__icon" aria-hidden="true"><AcademyIcon name="subir" /></span>
            <strong>Arrastra los diplomas aquí o <u>elígelos</u></strong>
            <small>Ej. ana.perez@correo.com.pdf o Diploma - Ana Pérez.pdf</small>
          </label>
          <div v-if="bulk.length" class="rows" style="margin-top: 14px">
            <div v-for="(item, index) in bulk" :key="index" class="row row--bulk">
              <span class="file-tile__icon">PDF</span>
              <div class="row__main"><strong>{{ item.file.name }}</strong><span>{{ item.studentId ? `→ ${bulkStudentName(item.studentId)}` : "Sin coincidencia: elígelo en el selector" }}</span></div>
              <select v-model.number="item.studentId" class="mini-input bulk-select" :disabled="item.state === 'subiendo' || item.state === 'listo'" :aria-label="`Asignar estudiante para ${item.file.name}`">
                <option :value="0">Elegir estudiante…</option>
                <option v-for="person in bulkStudents" :key="person.id" :value="person.id">{{ person.fullName }}</option>
              </select>
              <div class="row__actions">
                <span class="chip" :class="{ 'chip--ok': item.state === 'listo', 'chip--bad': item.state === 'error' || !item.studentId, 'chip--soft': item.state === 'pendiente' && item.studentId, 'chip--warn': item.state === 'subiendo' }">{{ item.state === "listo" ? "Emitido" : item.state === "error" ? item.message : item.state === "subiendo" ? "Subiendo…" : item.studentId ? "Listo para emitir" : "Sin asignar" }}</span>
                <button v-if="item.state !== 'subiendo'" type="button" class="ghost-action ghost-action--small ghost-action--danger" @click="removeBulk(index)">×</button>
              </div>
            </div>
            <div class="form-actions">
              <button type="button" class="ghost-action" @click="bulk = []">Limpiar</button>
              <button type="button" class="primary-action" :disabled="busy || !bulkReadyCount" @click="runBulk">Emitir {{ bulkReadyCount }} diplomas</button>
            </div>
          </div>
          </div>
        </details>
        </template>
      </template>

      <!-- HERRAMIENTAS -->
      <section v-else-if="tab === 'herramientas'" class="panel">
        <div class="panel__head">
          <div><h3>Herramientas</h3><p>Enlaces que el estudiante abre desde su campus: apps, plantillas, documentos, prompts.</p></div>
          <button type="button" class="primary-action" @click="editTool()">+ Agregar enlace</button>
        </div>
        <div v-if="!detail.tools.length" class="empty"><b><AcademyIcon name="herramienta" :size="24" /></b><strong>Sin herramientas todavía</strong>Agrega el primer enlace para este taller.</div>
        <div v-else class="tools">
          <article v-for="(tool, index) in detail.tools" :key="tool.id" class="tool">
            <img v-if="favicon(tool.url)" :src="favicon(tool.url)" alt="" width="40" height="40" loading="lazy" />
            <div class="tool__body">
              <strong>{{ tool.title }}</strong>
              <a :href="tool.url" target="_blank" rel="noopener">{{ tool.url.replace(/^https?:\/\//, "").replace(/\/$/, "") }}</a>
              <span v-if="tool.description">{{ tool.description }}</span>
              <span class="tool__chips"><span v-if="tool.category" class="chip chip--soft">{{ tool.category }}</span><span class="chip" :class="tool.block ? 'chip--warn' : 'chip--soft'">{{ tool.block ? tool.block.name : "Todos los bloques" }}</span></span>
            </div>
            <div class="tool__actions">
              <button type="button" class="ghost-action ghost-action--small" :disabled="index === 0" aria-label="Subir" @click="move('tools', detail.tools, index, -1)">↑</button>
              <button type="button" class="ghost-action ghost-action--small" :disabled="index === detail.tools.length - 1" aria-label="Bajar" @click="move('tools', detail.tools, index, 1)">↓</button>
              <button type="button" class="ghost-action ghost-action--small" @click="editTool(tool)">Editar</button>
              <button type="button" class="ghost-action ghost-action--small ghost-action--danger" @click="deleteTool(tool)">Quitar</button>
            </div>
          </article>
        </div>
      </section>

      <!-- VIDEOS -->
      <section v-else-if="tab === 'videos'" class="panel">
        <div class="panel__head">
          <div><h3>Videos</h3><p>Sube el archivo (MP4 recomendado) o pega un enlace de YouTube o Vimeo. Cada video es de un sábado: el alumno lo ve cuando su bloque llega a ese sábado.</p></div>
          <button type="button" class="primary-action" @click="editVideo()">+ Agregar video</button>
        </div>
        <div v-if="!detail.videos.length" class="empty"><b><AcademyIcon name="video" :size="26" /></b><strong>Sin videos todavía</strong>Sube la primera clase del taller.</div>
        <div v-for="[group, videos] in sessions" :key="group" class="vgroup">
          <h4>{{ group }}</h4>
          <div class="rows">
            <div v-for="video in videos" :key="video.id" class="row">
              <span class="file-tile__icon file-tile__icon--video">{{ video.source === "enlace" ? "URL" : "MP4" }}</span>
              <div class="row__main">
                <strong>{{ video.title }} <span class="chip" :class="video.block ? 'chip--warn' : 'chip--soft'">{{ video.block ? video.block.name : "Todos los bloques" }}</span></strong>
                <span>{{ video.source === "enlace" ? video.externalUrl : `${video.file?.name ?? ""} · ${video.file ? sizeLabel(video.file.size) : ""}` }}{{ video.durationSeconds ? ` · ${duration(video.durationSeconds)}` : "" }}</span>
              </div>
              <div class="row__actions">
                <button type="button" class="ghost-action ghost-action--small" aria-label="Subir" @click="move('videos', detail.videos, detail.videos.indexOf(video), -1)">↑</button>
                <button type="button" class="ghost-action ghost-action--small" aria-label="Bajar" @click="move('videos', detail.videos, detail.videos.indexOf(video), 1)">↓</button>
                <a class="ghost-action ghost-action--small" :href="video.source === 'enlace' ? video.externalUrl : api.fileUrl(video.file!)" target="_blank" rel="noopener">Ver</a>
                <button type="button" class="ghost-action ghost-action--small" @click="editVideo(video)">Editar</button>
                <button type="button" class="ghost-action ghost-action--small ghost-action--danger" @click="deleteVideo(video)">Eliminar</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- TEXTOS DEL DIPLOMA -->
      <section v-else-if="tab === 'textos'" class="panel">
        <div class="panel__head">
          <div><h3>Textos del diploma</h3><p>Edita las frases fijas del diploma y mira el resultado en vivo. Aplican a los diplomas de todos los talleres.</p></div>
        </div>
        <div class="auto">
          <div class="auto__stage">
            <DiplomaReplica :data="designPreview" :design="designForm" />
            <div class="auto__stage-foot">
              <span><AcademyIcon name="destello" :size="13" fill /> Vista previa en vivo · {{ previewPerson ? previewPerson.fullName : "ejemplo" }}</span>
              <button type="button" class="ghost-action ghost-action--small" @click="previewDesign">Ver el PDF real ↗</button>
            </div>
          </div>
          <form class="auto__form" @submit.prevent="saveDesign">
            <label v-for="field in DESIGN_FIELDS" :key="field.key" class="field">{{ field.label }}
              <input v-model="designForm[field.key]" maxlength="120" :placeholder="DEFAULT_DIPLOMA_DESIGN[field.key]" />
              <small>{{ field.hint }} Si lo dejas vacío vuelve a “{{ DEFAULT_DIPLOMA_DESIGN[field.key] }}”.</small>
            </label>
            <div class="form-actions">
              <button type="button" class="ghost-action" @click="resetDesign">Restablecer textos originales</button>
              <button type="submit" class="primary-action" :disabled="designSaving || !designLoaded || !designDirty">{{ designSaving ? "Guardando…" : designDirty ? "Guardar textos" : "Sin cambios" }}</button>
            </div>
          </form>
        </div>
      </section>

      <!-- SELLO -->
      <section v-else-if="tab === 'sello'" class="panel">
        <div class="panel__head">
          <div><h3>Sello del diploma</h3><p>Un sello de tinta sobre el diploma. Arrástralo hasta donde quieras que se imprima; el texto del centro es el nombre del bloque de cada alumno.</p></div>
          <label class="toggle seal__toggle"><input v-model="sealForm.enabled" type="checkbox" /> {{ sealForm.enabled ? "Sello activado" : "Sello desactivado" }}</label>
        </div>
        <div class="auto">
          <div class="auto__stage">
            <DiplomaReplica :data="designPreview" :design="detail.diplomaDesign" :seal="sealPreview" draggable @move="moveSeal" />
            <div class="auto__stage-foot">
              <span v-if="sealForm.enabled"><AcademyIcon name="destello" :size="13" fill /> {{ sealDrawing ? "Dibujando el sello…" : "Arrastra el sello con el cursor o muévelo con las flechas del teclado." }}</span>
              <span v-else>Activa el sello para verlo sobre el diploma.</span>
              <button type="button" class="ghost-action ghost-action--small" :disabled="!sealForm.enabled" @click="previewSealPdf">Ver el PDF real ↗</button>
            </div>
          </div>
          <form class="auto__form" @submit.prevent="saveSeal">
            <label class="field">Texto de arriba<input v-model="sealForm.topText" maxlength="40" placeholder="AI ACADEMY" /><small>En arco, en la parte superior. Siempre en mayúsculas.</small></label>
            <label class="field">Texto de abajo<input v-model="sealForm.bottomText" maxlength="40" placeholder="CAMPUSLANDS GUATEMALA" /><small>En arco, en la parte inferior.</small></label>
            <div class="field">Texto del centro
              <div class="seal__center"><strong>{{ sealCenter || "Nombre del bloque" }}</strong><small>Sale solo del bloque en el que está inscrito cada alumno. En esta vista se usa el bloque más reciente del taller.</small></div>
            </div>
            <label class="field seal__range">Tamaño <output>{{ sealForm.size }} pt</output><input v-model.number="sealForm.size" type="range" min="70" max="260" step="2" /></label>
            <label class="field seal__range">Inclinación <output>{{ sealForm.rotation }}°</output><input v-model.number="sealForm.rotation" type="range" min="-45" max="45" step="1" /></label>
            <label class="field seal__range">Desgaste de la tinta <output>{{ sealForm.wear }}%</output><input v-model.number="sealForm.wear" type="range" min="0" max="100" step="5" /></label>
            <div class="field">Posición
              <div class="seal__pos">
                <label>X <input v-model.number="sealForm.x" class="mini-input" type="number" min="40" max="752" /></label>
                <label>Y <input v-model.number="sealForm.y" class="mini-input" type="number" min="40" max="572" /></label>
                <button type="button" class="ghost-action ghost-action--small" @click="placeSeal('derecha')">Junto a la firma, derecha</button>
                <button type="button" class="ghost-action ghost-action--small" @click="placeSeal('izquierda')">Junto a la firma, izquierda</button>
              </div>
              <small>En puntos de la hoja, desde la esquina inferior izquierda. Lo que ves aquí es lo que se imprime.</small>
            </div>
            <div class="form-actions">
              <button type="button" class="ghost-action" @click="resetSeal">Restablecer</button>
              <button type="submit" class="primary-action" :disabled="sealSaving || !sealLoaded || !sealDirty">{{ sealSaving ? "Guardando…" : sealDirty ? "Guardar sello" : "Sin cambios" }}</button>
            </div>
          </form>
        </div>
      </section>

      <!-- FIRMA -->
      <section v-else-if="tab === 'firma'" class="panel">
        <div class="panel__head">
          <div><h3>Firma del diploma</h3><p>Una imagen PNG de la firma montada sobre la línea. Va en la versión digital del diploma (campus y página de verificación, la que se comparte en LinkedIn). En las descargas se añade solo cuando lo eliges.</p></div>
          <label class="toggle seal__toggle"><input v-model="signatureForm.enabled" type="checkbox" /> {{ signatureForm.enabled ? "Firma activada" : "Firma desactivada" }}</label>
        </div>
        <div class="auto">
          <div class="auto__stage">
            <DiplomaReplica :data="designPreview" :design="detail.diplomaDesign" :seal="autoSeal" :signature="signaturePreview" signature-draggable @move-signature="moveSignature" />
            <div class="auto__stage-foot">
              <span v-if="signaturePreview"><AcademyIcon name="destello" :size="13" fill /> Arrastra la firma con el cursor o muévela con las flechas del teclado.</span>
              <span v-else-if="signatureForm.enabled">Sube la imagen PNG de la firma para verla sobre el diploma.</span>
              <span v-else>Activa la firma para verla sobre el diploma.</span>
              <button type="button" class="ghost-action ghost-action--small" :disabled="!signaturePreview" @click="previewSignaturePdf">Ver el PDF con firma ↗</button>
            </div>
          </div>
          <form class="auto__form" @submit.prevent="saveSignature">
            <div class="field">Imagen de la firma
              <div class="sig__file">
                <div v-if="signatureImage" class="sig__thumb"><img :src="signatureImage.url" alt="Firma actual" /></div>
                <div class="sig__actions">
                  <label class="ghost-action ghost-action--small sig__upload" :class="{ 'is-busy': signatureUploading }"><input type="file" accept="image/png,.png" hidden :disabled="signatureUploading" @change="uploadSignature" />{{ signatureUploading ? "Subiendo…" : signatureImage ? "Cambiar imagen" : "Subir PNG" }}</label>
                  <button v-if="signatureImage" type="button" class="ghost-action ghost-action--small ghost-action--danger" @click="removeSignatureImage">Quitar</button>
                </div>
              </div>
              <small>PNG con fondo transparente, hasta 3 MB. Se recortan los bordes vacíos para que la posición corresponda al trazo.</small>
            </div>
            <label class="field seal__range">Ancho <output>{{ signatureForm.width }} pt</output><input v-model.number="signatureForm.width" type="range" min="40" max="420" step="2" /></label>
            <label class="field seal__range">Giro <output>{{ signatureForm.rotation }}°</output><input v-model.number="signatureForm.rotation" type="range" min="-90" max="90" step="1" /><small>Gira sobre su centro: negativo hacia la derecha, positivo hacia la izquierda. <button type="button" class="link-action" @click="straightenSignature">Enderezar</button></small></label>
            <div class="field">Posición
              <div class="seal__pos">
                <label>X <input v-model.number="signatureForm.x" class="mini-input" type="number" min="40" max="752" /></label>
                <label>Y <input v-model.number="signatureForm.y" class="mini-input" type="number" min="40" max="572" /></label>
                <button type="button" class="ghost-action ghost-action--small" @click="placeSignature">Sobre la línea de firma</button>
              </div>
              <small>En puntos de la hoja, desde la esquina inferior izquierda (centro de la imagen). Lo que ves aquí es lo que se imprime.</small>
            </div>
            <div class="field">Descargas
              <label class="toggle seal__toggle"><input v-model="signatureForm.studentDownload" type="checkbox" /> El PDF que descarga el estudiante lleva la firma</label>
              <small>En el campus el diploma siempre se ve firmado. Esta opción decide si el archivo que el estudiante descarga desde ahí va firmado. En este panel lo eliges al descargar, con la casilla «Con firma» de la pestaña Diplomas.</small>
            </div>
            <div class="form-actions">
              <button type="button" class="ghost-action" @click="resetSignature">Restablecer posición</button>
              <button type="submit" class="primary-action" :disabled="signatureSaving || !signatureLoaded || !signatureDirty">{{ signatureSaving ? "Guardando…" : signatureDirty ? "Guardar firma" : "Sin cambios" }}</button>
            </div>
          </form>
        </div>
      </section>

      <!-- PUBLICACIÓN -->
      <AcademyAdmin v-else-if="tab === 'publicacion'" :api="api" :cms-url="cmsUrl" :only-key="workshopKey" embedded @notice="(message, type) => emit('notice', message, type)" />

      <!-- AJUSTES -->
      <form v-else class="panel" @submit.prevent="saveSettings">
        <div class="panel__head"><div><h3>Ajustes del taller</h3><p>Identidad del taller en el campus y en el administrador.</p></div></div>
        <div class="grid-2">
          <label class="field">Nombre<input v-model="settings.title" maxlength="120" required /></label>
          <label class="field">Código<input v-model="settings.code" maxlength="16" required /></label>
        </div>
        <label class="field" style="margin-top: 12px">Descripción<textarea v-model="settings.description" maxlength="420"></textarea></label>
        <div class="grid-2" style="margin-top: 12px">
          <label class="field">Horas<input v-model.number="settings.hours" type="number" min="1" max="400" /></label>
          <label class="field">Color<input v-model="settings.accent" type="color" /></label>
        </div>
        <label class="toggle" style="margin-top: 16px"><input v-model="settings.isPublic" type="checkbox" /> Visible en la web pública de AI Academy</label>
        <div class="form-actions"><button type="submit" class="primary-action" :disabled="busy">{{ busy ? "Guardando…" : "Guardar ajustes" }}</button></div>
      </form>
    </template>

    <!-- Diploma -->
    <transition name="modal">
      <div v-if="editing" class="modal" role="dialog" aria-modal="true" aria-labelledby="diploma" @click.self="editing = null">
        <form class="modal__card" @submit.prevent="saveDiploma">
          <h3 id="diploma">{{ editing.id ? "Editar diploma" : isCodeup ? "Cargar diploma PDF (MINEDUC)" : "Emitir diploma" }}</h3>
          <p>{{ isCodeup ? "Adjunta o reemplaza el PDF oficial del MINEDUC. El camper lo verá embebido en su campus y en su enlace de verificación." : "El estudiante lo verá en su campus con su identificador verificable y el botón para agregarlo a LinkedIn." }}</p>
          <label class="field">Título de la credencial<input v-model="editing.title" maxlength="160" required /></label>
          <div class="grid-2" style="margin-top: 12px">
            <label class="field">Fecha de emisión<input v-model="editing.issuedAt" type="date" required /></label>
            <label class="field">Horas<input v-model.number="editing.hours" type="number" min="1" max="400" /></label>
          </div>
          <label class="field" style="margin-top: 12px">Competencias<input v-model="editing.skills" :placeholder="isCodeup ? 'Fullstack, JavaScript, Node.js, Bases de Datos' : 'Prompts, Agentes, Automatización'" /><small>Separadas por comas. Aparecen en el campus y en la verificación.</small></label>
          <div class="field" style="margin-top: 12px">{{ isCodeup ? "PDF oficial del MINEDUC" : "Diploma en PDF" }}
            <div v-if="editing.uploading !== null" class="file-tile"><span class="file-tile__icon">PDF</span><div><strong>Subiendo… {{ editing.uploading }}%</strong><span class="progress"><i :style="{ width: `${editing.uploading}%` }"></i></span></div></div>
            <div v-else-if="editing.file" class="file-tile">
              <span class="file-tile__icon">PDF</span>
              <div><strong>{{ editing.file.name }}</strong><span>{{ sizeLabel(editing.file.size) }}</span></div>
              <button type="button" class="ghost-action ghost-action--small ghost-action--danger" @click="editing.file = null">Quitar</button>
            </div>
            <label v-else class="drop" @dragover.prevent @drop.prevent="attachDiplomaPdf($event.dataTransfer?.files?.[0])">
              <input type="file" accept="application/pdf,.pdf" @change="attachDiplomaPdf(($event.target as HTMLInputElement).files?.[0])" />
              <span class="drop__icon" aria-hidden="true"><AcademyIcon name="subir" /></span>
              <strong>{{ isCodeup ? "Arrastra el PDF del MINEDUC o " : "Arrastra el PDF o " }}<u>elígelo</u></strong>
              <small>{{ isCodeup ? "Solo PDF · se entrega íntegro en el campus y la verificación." : "Queda privado: solo el estudiante puede descargarlo." }}</small>
            </label>
          </div>
          <div class="form-actions">
            <button type="button" class="ghost-action" @click="editing = null">Cancelar</button>
            <button type="submit" class="primary-action" :disabled="busy || editing.uploading !== null || (isCodeup && !editing.file)">{{ busy ? "Guardando…" : editing.id ? "Guardar cambios" : "Guardar diploma PDF" }}</button>
          </div>
        </form>
      </div>
    </transition>

    <!-- Bloque -->
    <transition name="modal">
      <div v-if="blockOpen" class="modal" role="dialog" aria-modal="true" aria-labelledby="nuevo-bloque" @click.self="blockOpen = false">
        <form class="modal__card" @submit.prevent="createBlock">
          <h3 id="nuevo-bloque">Nuevo bloque</h3>
          <p>Una nueva edición del taller con su propio grupo de alumnos. Empieza sin iniciar (0 %).</p>
          <label class="field">Nombre<input v-model="blockForm.name" maxlength="80" required placeholder="Ej. Bloque octubre 2026" /></label>
          <div class="grid-2" style="margin-top: 12px">
            <label class="field">Fecha de inicio<input v-model="blockForm.startDate" type="date" /></label>
            <label class="field">Sesiones (sábados)<select v-model.number="blockForm.totalSessions"><option v-for="number in 12" :key="number" :value="number">{{ number }}</option></select></label>
          </div>
          <p v-if="blockError" class="error" style="margin-top: 12px">{{ blockError }}</p>
          <div class="form-actions">
            <button type="button" class="ghost-action" @click="blockOpen = false">Cancelar</button>
            <button type="submit" class="primary-action" :disabled="busy">{{ busy ? "Creando…" : "Crear bloque" }}</button>
          </div>
        </form>
      </div>
    </transition>

    <!-- Herramienta -->
    <transition name="modal">
      <div v-if="toolOpen" class="modal" role="dialog" aria-modal="true" aria-labelledby="herramienta" @click.self="toolOpen = false">
        <form class="modal__card" @submit.prevent="saveTool">
          <h3 id="herramienta">{{ toolForm.id ? "Editar herramienta" : "Agregar herramienta" }}</h3>
          <p>El logo del sitio aparece solo.</p>
          <div class="grid-2">
            <label class="field">Nombre<input v-model="toolForm.title" maxlength="120" required placeholder="Ej. ChatGPT" /></label>
            <label class="field">Categoría<input v-model="toolForm.category" maxlength="40" placeholder="Ej. Asistente, Plantilla" /></label>
          </div>
          <label class="field" style="margin-top: 12px">Enlace<input v-model="toolForm.url" type="url" required placeholder="https://…" /></label>
          <label class="field" style="margin-top: 12px">¿Para qué bloque?
            <select v-model.number="toolForm.block">
              <option :value="0">Todos los bloques</option>
              <option v-for="block in blocks" :key="block.id" :value="block.id">Solo {{ block.name }}</option>
            </select>
          </label>
          <label class="field" style="margin-top: 12px">Para qué sirve<textarea v-model="toolForm.description" maxlength="400"></textarea></label>
          <div class="form-actions">
            <button type="button" class="ghost-action" @click="toolOpen = false">Cancelar</button>
            <button type="submit" class="primary-action" :disabled="busy">{{ busy ? "Guardando…" : "Guardar" }}</button>
          </div>
        </form>
      </div>
    </transition>

    <!-- Video -->
    <transition name="modal">
      <div v-if="videoOpen" class="modal" role="dialog" aria-modal="true" aria-labelledby="video" @click.self="videoUpload === null && (videoOpen = false)">
        <form class="modal__card" @submit.prevent="saveVideo">
          <h3 id="video">{{ videoForm.id ? "Editar video" : "Agregar video" }}</h3>
          <p>Los archivos quedan privados y se reproducen solo dentro del campus.</p>
          <div class="seg" style="margin-bottom: 14px">
            <button type="button" :class="{ active: videoForm.source === 'archivo' }" @click="videoForm.source = 'archivo'">Subir archivo</button>
            <button type="button" :class="{ active: videoForm.source === 'enlace' }" @click="videoForm.source = 'enlace'">Enlace (YouTube, Vimeo)</button>
          </div>
          <template v-if="videoForm.source === 'archivo'">
            <div v-if="videoUpload !== null" class="file-tile"><span class="file-tile__icon file-tile__icon--video">MP4</span><div><strong>Subiendo… {{ videoUpload }}%</strong><span class="progress"><i :style="{ width: `${videoUpload}%` }"></i></span></div></div>
            <div v-else-if="videoForm.file" class="file-tile">
              <span class="file-tile__icon file-tile__icon--video">MP4</span>
              <div><strong>{{ videoForm.file.name }}</strong><span>{{ sizeLabel(videoForm.file.size) }}{{ videoForm.durationSeconds ? ` · ${duration(videoForm.durationSeconds)}` : "" }}</span></div>
              <button type="button" class="ghost-action ghost-action--small" @click="videoForm.file = null">Cambiar</button>
            </div>
            <label v-else class="drop" :class="{ 'drop--over': videoOver }" @dragover.prevent="videoOver = true" @dragleave.prevent="videoOver = false" @drop.prevent="attachVideo($event.dataTransfer?.files?.[0])">
              <input type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov" @change="attachVideo(($event.target as HTMLInputElement).files?.[0])" />
              <span class="drop__icon" aria-hidden="true"><AcademyIcon name="video" /></span>
              <strong>Arrastra el video o <u>elígelo</u></strong>
              <small>MP4, WebM o MOV · hasta 2 GB</small>
            </label>
          </template>
          <label v-else class="field">Enlace del video<input v-model="videoForm.externalUrl" type="url" placeholder="https://www.youtube.com/watch?v=…" required /></label>
          <div class="grid-2" style="margin-top: 12px">
            <label class="field">Título<input v-model="videoForm.title" maxlength="160" required /></label>
            <label class="field">Sesión
              <select v-model="videoForm.session">
                <option v-for="number in maxSessions" :key="number" :value="number">Sábado {{ number }}</option>
                <option :value="null">Material complementario (siempre visible)</option>
              </select>
            </label>
          </div>
          <label class="field" style="margin-top: 12px">¿Para qué bloque?
            <select v-model.number="videoForm.block">
              <option :value="0">Todos los bloques</option>
              <option v-for="block in blocks" :key="block.id" :value="block.id">Solo {{ block.name }}</option>
            </select>
            <small>Usa "Solo …" para la grabación propia de un bloque.</small>
          </label>
          <label class="field" style="margin-top: 12px">Descripción<textarea v-model="videoForm.description" maxlength="600"></textarea></label>
          <div class="form-actions">
            <button type="button" class="ghost-action" :disabled="videoUpload !== null" @click="videoOpen = false">Cancelar</button>
            <button type="submit" class="primary-action" :disabled="busy || videoUpload !== null || (videoForm.source === 'archivo' && !videoForm.file)">{{ busy ? "Guardando…" : "Publicar video" }}</button>
          </div>
        </form>
      </div>
    </transition>
  </section>
</template>

<style scoped src="./academy-admin.css"></style>
<style scoped>
.detail { padding-bottom: 80px; }
.seal__toggle { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 700; cursor: pointer; }
.seal__center { display: grid; gap: 4px; padding: 10px 12px; border: 1px dashed var(--line); border-radius: 12px; }
.seal__center strong { font: 800 15px/1.2 ui-monospace, monospace; letter-spacing: 0.04em; }
.seal__center small { color: var(--muted); font-size: 11px; }
.seal__range { position: relative; }
.seal__range output { position: absolute; top: 0; right: 0; color: var(--accent); font: 700 12px/1.4 ui-monospace, monospace; }
.seal__range input[type="range"] { width: 100%; min-height: 0; padding: 0; margin-top: 6px; border: 0; background: transparent; accent-color: var(--accent); }
.seal__pos { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.seal__pos label { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; }
.seal__pos .mini-input { width: 76px; }
.sig__file { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.sig__thumb { display: grid; width: 180px; min-height: 64px; padding: 10px 14px; place-items: center; border-radius: 12px; background: #fff; }
.sig__thumb img { display: block; max-width: 100%; max-height: 72px; }
.sig__actions { display: flex; flex-wrap: wrap; gap: 8px; }
.sig__upload { cursor: pointer; }
.sig__upload.is-busy { opacity: .6; cursor: wait; }
.dl-bar__sig { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; cursor: pointer; }
.dl-bar__sig input { width: 15px; height: 15px; margin: 0; accent-color: var(--accent); }
.dl-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 12px; padding: 10px 12px; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 14px; background: rgba(2, 9, 34, 0.45); }
.dl-bar__all { display: inline-flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; font-weight: 700; cursor: pointer; }
.dl-bar__all input, .row__pick { width: 16px; height: 16px; flex: none; accent-color: var(--accent); }
.dl-bar__count { color: var(--muted); font-size: 12px; }
.dl-bar__regen { margin-left: auto; }
.row__num { margin-right: 4px; color: var(--accent); font: 800 11px/1 ui-monospace, monospace; letter-spacing: 0.04em; }
.dl-bar__zip { display: inline-flex; align-items: center; gap: 8px; }
.row--pickable { grid-template-columns: auto auto minmax(0, 1fr) auto; }
.row__pick { cursor: pointer; }
.row__pick--empty { display: inline-block; }
.row--picked { border-color: color-mix(in srgb, var(--accent) 50%, transparent); background: color-mix(in srgb, var(--accent) 7%, transparent); }
.auto { display: grid; gap: 22px; }
.auto__stage { display: grid; gap: 10px; align-content: start; }
.auto__stage-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; color: var(--muted); font-size: 12px; }
.auto__stage-foot span { display: inline-flex; align-items: center; gap: 6px; }
.auto__form { display: grid; gap: 14px; align-content: start; }
.auto__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; }
.auto__head span { color: var(--muted); font-size: 12px; }
.auto__list { display: grid; gap: 6px; max-height: 320px; overflow: auto; padding-right: 4px; }
.auto__item { display: flex; align-items: center; gap: 10px; padding: 9px 12px; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; cursor: pointer; transition: border-color 0.2s, background 0.2s; }
.auto__item.active { border-color: color-mix(in srgb, var(--accent) 60%, transparent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.auto__item.done { cursor: default; opacity: 0.6; }
.auto__item input { accent-color: var(--accent); }
.auto__item .avatar { width: 32px; height: 32px; font-size: 11px; }
.auto__who { display: grid; flex: 1; min-width: 0; }
.auto__who strong { overflow: hidden; font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
.auto__who small { color: var(--muted); font-size: 11px; }
.auto__empty { margin: 0; padding: 18px; color: var(--muted); font-size: 13px; text-align: center; }
.auto__result { display: flex; flex-wrap: wrap; gap: 6px; }
.manual { padding: 0; }
.manual__summary { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 20px 22px; cursor: pointer; list-style: none; }
.manual__summary::-webkit-details-marker { display: none; }
.manual__summary span { display: grid; gap: 4px; }
.manual__summary strong { font-size: 15px; }
.manual__summary small { color: var(--muted); font-size: 12px; }
.manual[open] .manual__summary { border-bottom: 1px solid rgba(255, 255, 255, 0.06); }
.manual > .issue, .manual__bulk { padding: 20px 22px; }
.manual__bulk { border-top: 1px solid rgba(255, 255, 255, 0.06); }
.manual__bulk--open { margin-top: 22px; padding: 22px 0 0; }
.bulk-date { display: grid; gap: 4px; color: var(--muted); font-size: 11px; flex: none; }
.row--bulk { grid-template-columns: auto minmax(0, 1fr) minmax(170px, 230px) auto; }
.bulk-select { max-width: 230px; width: 100%; }
.row-pdf-upload { position: relative; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; overflow: hidden; }
.row-pdf-upload input[type="file"] { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.row-pdf-upload.is-busy { opacity: 0.65; cursor: wait; }
@media (max-width: 820px) { .row--bulk { grid-template-columns: auto minmax(0, 1fr); } .bulk-select { max-width: none; grid-column: 1 / -1; } }
@media (min-width: 1180px) { .auto { grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); } .auto__stage { position: sticky; top: 20px; } }
.blocks { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); gap: 14px; }
.block { display: grid; gap: 14px; padding: 18px; border: 1px solid var(--line); border-radius: 20px; background: var(--card); }
.block--en-curso { border-color: color-mix(in srgb, var(--accent) 45%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 12%, transparent), 0 18px 40px rgba(0, 0, 30, 0.35); }
.block__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.block__name { width: 100%; padding: 4px 6px; margin: -4px -6px 6px; border: 1px solid transparent; border-radius: 8px; color: #fff; background: transparent; font: inherit; font-size: 17px; font-weight: 700; }
.block__name:hover, .block__name:focus { border-color: var(--line); outline: 0; background: rgba(2, 9, 34, 0.6); }
.block__meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; }
.block__pct { display: grid; justify-items: end; }
.block__pct b { color: var(--accent); font: 800 30px/1 ui-monospace, monospace; letter-spacing: -0.04em; }
.block__pct small { color: var(--muted); font-size: 11px; }
.block__bar { height: 8px; overflow: hidden; border-radius: 999px; background: rgba(255, 255, 255, 0.07); }
.block__bar i { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #50c8ff, var(--accent)); transition: width 0.4s cubic-bezier(0.2, 0.9, 0.2, 1); }
.block__sessions { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; }
.block__session { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: auto; min-height: 40px; padding: 8px 10px; border: 1px dashed var(--line); border-radius: 12px; color: var(--muted); background: transparent; font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; transition: background 0.2s, border-color 0.2s, color 0.2s; }
.block__session:hover { border-color: var(--accent); color: #fff; }
.block__session.done { border-style: solid; border-color: color-mix(in srgb, var(--accent) 50%, transparent); color: #fff; background: color-mix(in srgb, var(--accent) 16%, transparent); }
.block__session.now { color: #030b28; background: var(--accent); }
.block__foot { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; padding-top: 12px; border-top: 1px solid rgba(255, 255, 255, 0.06); }
.block__foot label { display: grid; gap: 4px; color: var(--muted); font-size: 11px; }
.block-filter { margin-bottom: 14px; flex-wrap: wrap; }
.tool__chips { display: flex; flex-wrap: wrap; gap: 6px; }
.enroll { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) auto; align-items: end; gap: 12px; margin-bottom: 18px; padding: 16px; border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent); border-radius: 18px; background: color-mix(in srgb, var(--accent) 6%, rgba(2, 9, 34, 0.5)); }
.enroll .primary-action { min-height: 44px; }
.enroll__new { grid-column: 1 / -1; justify-self: start; font-size: 12px; }
.issue { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: 14px; }
.issue > .field { align-content: start; }
.issue__wide { grid-column: 1 / -1; }
.issue .grid-2 { margin: 0; }
.field select { width: 100%; min-height: 44px; padding: 0 12px; border: 1px solid var(--line); border-radius: 12px; color: #fff; background: rgba(2, 9, 34, 0.7); font: inherit; font-size: 14px; }
.field select:focus { outline: 0; border-color: var(--accent); }
.field select option, .field select optgroup { color: #fff; background: #07102e; }
.drop--compact { min-height: 0; padding: 14px; }
@media (max-width: 760px) { .enroll, .issue { grid-template-columns: 1fr; } }
.detail__back { margin-bottom: 18px; font-size: 13px; }
.hero { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 24px; padding: clamp(24px, 3vw, 36px); overflow: hidden; border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent); border-radius: 28px; background: radial-gradient(circle at 90% 0%, color-mix(in srgb, var(--accent) 26%, transparent), transparent 55%), var(--card); isolation: isolate; }
.hero__orb { position: absolute; right: -6%; bottom: -60%; z-index: -1; width: 46%; aspect-ratio: 1; border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent); border-radius: 50%; box-shadow: 0 0 120px color-mix(in srgb, var(--accent) 22%, transparent), inset 0 0 60px color-mix(in srgb, var(--accent) 10%, transparent); }
.hero__chips { display: flex; flex-wrap: wrap; gap: 8px; }
.hero h1 { margin: 14px 0 0; font-size: clamp(30px, 3.6vw, 48px); line-height: 1.02; letter-spacing: -0.045em; }
.hero p { max-width: 640px; margin: 12px 0 0; color: var(--muted); font-size: 14px; line-height: 1.6; }
.hero__stats { display: grid; grid-template-columns: repeat(4, auto); gap: 22px; margin: 0; }
.hero__stats dt { font: 800 30px/1 ui-monospace, monospace; }
.hero__stats dd { margin: 6px 0 0; color: var(--muted); font-size: 11px; }
.tabs { position: sticky; top: 0; z-index: 5; display: flex; gap: 4px; margin: 18px 0; padding: 6px; overflow-x: auto; border: 1px solid var(--line); border-radius: 16px; background: rgba(5, 14, 47, 0.92); backdrop-filter: blur(14px); scrollbar-width: none; }
.tabs button { flex: none; min-height: 40px; padding: 0 16px; border: 0; border-radius: 11px; color: var(--muted); background: transparent; cursor: pointer; font-size: 13px; font-weight: 700; transition: background 0.2s, color 0.2s; }
.tabs button:hover { color: #fff; }
.tabs button.active { color: #030b28; background: var(--accent); }
.mini-input { min-height: 34px; padding: 0 10px; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 9px; color: #fff; background: var(--field); font: inherit; font-size: 12px; max-width: 170px; }
.tools { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr)); gap: 12px; }
.tool { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 14px; padding: 16px; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 18px; background: rgba(2, 9, 34, 0.55); }
.tool img { width: 40px; height: 40px; padding: 6px; border-radius: 12px; background: #fff; }
.tool__body { display: grid; gap: 5px; min-width: 0; }
.tool__body strong { font-size: 15px; }
.tool__body a { overflow: hidden; color: #9ad8ff; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.tool__body span:not(.chip) { color: var(--muted); font-size: 12px; line-height: 1.5; }
.tool__body .chip { justify-self: start; }
.tool__actions { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px; }
.vgroup + .vgroup { margin-top: 18px; }
.vgroup h4 { margin: 0 0 10px; color: var(--accent); font: 800 11px/1 ui-monospace, monospace; letter-spacing: 0.14em; text-transform: uppercase; }
.pick { display: grid; gap: 6px; max-height: 320px; margin-top: 14px; overflow: auto; }
.pick__item { display: grid; grid-template-columns: auto auto minmax(0, 1fr); align-items: center; gap: 12px; padding: 10px 12px; border: 1px solid rgba(255, 255, 255, 0.07); border-radius: 14px; cursor: pointer; }
.pick__item.active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); }
.pick__item input { accent-color: var(--green); }
.pick__item strong { display: block; font-size: 14px; }
.pick__item small { color: var(--muted); font-size: 12px; }
.pick__empty { color: var(--muted); font-size: 13px; text-align: center; }
@media (max-width: 900px) { .hero { grid-template-columns: 1fr; } .hero__stats { grid-template-columns: repeat(4, 1fr); } }
</style>
