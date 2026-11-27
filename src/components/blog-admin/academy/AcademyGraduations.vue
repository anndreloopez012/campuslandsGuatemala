<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import type {
  AcademyBlock,
  AcademyGraduation,
  AcademyGraduationEntry,
  AcademyPerson,
  AcademyProgram,
  AcademyWorkshop,
  BlogAdminApi,
  GraduationDoodle,
  GraduationFrameStyle,
} from "../../../lib/blog-admin";
import { slugify } from "../../../lib/blog-admin";
import { askConfirm } from "../../../lib/dialogs";
import { startBusy } from "../../../lib/busy";
import AcademyIcon from "./AcademyIcon.vue";

const props = defineProps<{ api: BlogAdminApi; cmsUrl: string }>();
const emit = defineEmits<{
  (e: "notice", message: string, type?: "success" | "error"): void;
  (e: "users"): void;
}>();

const PALETTE = ["#2CAAFF", "#00AA80", "#7A3CFF", "#57BBFF", "#FFC56B", "#FF7AD9", "#34D399"];

const FRAME_OPTIONS: { value: GraduationFrameStyle; label: string; hint: string }[] = [
  { value: "polaroid", label: "Polaroid de tiza", hint: "Marco clásico doble trazo con etiqueta inferior" },
  { value: "doble-trazo", label: "Doble trazo artesanal", hint: "Contorno de tiza libre a doble línea" },
  { value: "sello-puntos", label: "Postal punteada", hint: "Borde punteado estilo timbre de viaje" },
  { value: "esquinas-tech", label: "Esquinas tecnológicas", hint: "Escuadras de precisión estilo blueprint" },
];

const DOODLE_OPTIONS: { value: GraduationDoodle; label: string }[] = [
  { value: "cohete", label: "🚀 Cohete Orbital" },
  { value: "codigo", label: "💻 Código </>" },
  { value: "terminal", label: "⌨️ Terminal >_" },
  { value: "planeta", label: "🪐 Planeta Campus" },
  { value: "trofeo", label: "🏆 Trofeo" },
  { value: "rayo", label: "⚡ Rayo" },
  { value: "cafe", label: "☕ Café de código" },
  { value: "corazon", label: "💙 Corazón" },
  { value: "estrella", label: "✨ Estrella" },
  { value: "brujula", label: "🧭 Brújula" },
];

const loading = ref(true);
const error = ref("");
const programFilter = ref<"all" | AcademyProgram>("all");
const graduations = ref<AcademyGraduation[]>([]);
const workshops = ref<AcademyWorkshop[]>([]);
const allStudents = ref<AcademyPerson[]>([]);

const selectedId = ref<number | null>(null);
const detailLoading = ref(false);
const activeGraduation = ref<AcademyGraduation | null>(null);
const entries = ref<AcademyGraduationEntry[]>([]);
const entryFilter = ref<"all" | "ready" | "pending">("all");

const modalOpen = ref(false);
const savingGrad = ref(false);
const gradError = ref("");
const gradForm = reactive({
  id: 0,
  title: "",
  slug: "",
  code: "GRAD.01",
  program: "codeup" as AcademyProgram,
  cohortLabel: "",
  boardTitle: "",
  boardSubtitle: "",
  ceremonyDate: new Date().toISOString().slice(0, 10),
  accent: "#2CAAFF",
  isPublic: true,
  submissionsOpen: true,
  workshop: "",
  block: 0,
  importFromWorkshop: true,
});

const assignStudentId = ref(0);
const assignWorkshopKey = ref("");
const assignBlockId = ref(0);
const assigning = ref(false);

const entryModalOpen = ref(false);
const entrySaving = ref(false);
const entryUploading = ref<number | null>(null);
const entryError = ref("");
const entryForm = reactive({
  id: 0,
  studentName: "",
  studentEmail: "",
  photoId: null as number | null,
  photoPreview: "",
  tagline: "",
  roleTitle: "",
  message: "",
  frameStyle: "polaroid" as GraduationFrameStyle,
  doodle: "cohete" as GraduationDoodle,
  tilt: -3,
});

const say = (msg: string, type: "success" | "error" = "success") => emit("notice", msg, type);
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("") || "C";

const photoFullUrl = (url?: string) => {
  if (!url) return "";
  return url.startsWith("http") ? url : `${props.cmsUrl}${url}`;
};

const filteredGraduations = computed(() =>
  graduations.value.filter((g) => programFilter.value === "all" || g.program === programFilter.value),
);

const totals = computed(() =>
  graduations.value.reduce(
    (acc, g) => ({
      blocks: acc.blocks + 1,
      students: acc.students + (g.counts?.students ?? 0),
      submitted: acc.submitted + (g.counts?.submitted ?? 0),
    }),
    { blocks: 0, students: 0, submitted: 0 },
  ),
);

const boundStudentIds = computed(() => new Set(entries.value.map((e) => e.student?.id).filter(Boolean)));
const availableStudents = computed(() =>
  allStudents.value
    .filter((s) => !boundStudentIds.value.has(s.id) && !s.blocked)
    .sort((a, b) => a.fullName.localeCompare(b.fullName, "es")),
);

const filteredEntries = computed(() =>
  entries.value.filter((e) => {
    if (entryFilter.value === "ready") return e.isComplete;
    if (entryFilter.value === "pending") return !e.isComplete;
    return true;
  }),
);

const blocksForGradForm = computed<AcademyBlock[]>(() => {
  const w = workshops.value.find((item) => item.key === gradForm.workshop);
  return w?.blocks ?? [];
});

const blocksForAssign = computed<AcademyBlock[]>(() => {
  const w = workshops.value.find((item) => item.key === assignWorkshopKey.value);
  return w?.blocks ?? [];
});

async function loadAll(quiet = false) {
  if (!quiet) loading.value = true;
  error.value = "";
  try {
    const [gradRes, ovRes, userRes] = await Promise.all([
      props.api.graduations("all"),
      props.api.academyOverview("all"),
      props.api.academyUsers("student"),
    ]);
    graduations.value = gradRes.graduations;
    workshops.value = ovRes.workshops;
    allStudents.value = userRes.users;
  } catch (err) {
    error.value = err instanceof Error ? err.message : "No se pudieron cargar las graduaciones.";
  } finally {
    loading.value = false;
  }
}

async function openDetail(grad: AcademyGraduation, quiet = false) {
  selectedId.value = grad.id;
  if (!quiet) detailLoading.value = true;
  try {
    const res = await props.api.graduationDetail(grad.id);
    activeGraduation.value = res.graduation;
    entries.value = res.entries;
  } catch (err) {
    say(err instanceof Error ? err.message : "No se pudo abrir el bloque de graduación.", "error");
  } finally {
    detailLoading.value = false;
  }
}

function closeDetail() {
  selectedId.value = null;
  activeGraduation.value = null;
  entries.value = [];
  void loadAll(true);
}

function openCreateModal() {
  const nextNum = String(graduations.value.length + 1).padStart(2, "0");
  Object.assign(gradForm, {
    id: 0,
    title: "",
    slug: "",
    code: `GRAD.${nextNum}`,
    program: programFilter.value === "ai-academy" ? "ai-academy" : "codeup",
    cohortLabel: "Promoción 2026 · Campuslands Guatemala",
    boardTitle: "Our Coding Adventure",
    boardSubtitle: "Cada foto y mensaje dibujados en vivo en nuestra pizarra tecnológica de graduación.",
    ceremonyDate: new Date().toISOString().slice(0, 10),
    accent: programFilter.value === "ai-academy" ? "#7A3CFF" : "#2CAAFF",
    isPublic: true,
    submissionsOpen: true,
    workshop: "",
    block: 0,
    importFromWorkshop: true,
  });
  gradError.value = "";
  modalOpen.value = true;
}

function openEditModal(grad: AcademyGraduation) {
  Object.assign(gradForm, {
    id: grad.id,
    title: grad.title,
    slug: grad.slug,
    code: grad.code,
    program: grad.program,
    cohortLabel: grad.cohortLabel,
    boardTitle: grad.boardTitle,
    boardSubtitle: grad.boardSubtitle,
    ceremonyDate: grad.ceremonyDate || new Date().toISOString().slice(0, 10),
    accent: grad.accent,
    isPublic: grad.isPublic,
    submissionsOpen: grad.submissionsOpen,
    workshop: grad.workshop?.key || "",
    block: grad.block?.id || 0,
    importFromWorkshop: false,
  });
  gradError.value = "";
  modalOpen.value = true;
}

function syncSlug() {
  if (!gradForm.id) {
    gradForm.slug = slugify(`${gradForm.title}`);
  }
  if (!gradForm.boardTitle || gradForm.boardTitle === "Our Coding Adventure") {
    gradForm.boardTitle = `Our Coding Adventure · ${gradForm.code}`;
  }
}

async function saveGraduationForm() {
  gradError.value = "";
  if (!gradForm.title.trim() || !gradForm.code.trim()) {
    gradError.value = "Escribe el título y el código del bloque de graduación.";
    return;
  }
  savingGrad.value = true;
  try {
    const saved = await props.api.saveGraduation(
      {
        title: gradForm.title,
        slug: gradForm.slug || slugify(gradForm.title),
        code: gradForm.code,
        program: gradForm.program,
        cohortLabel: gradForm.cohortLabel,
        boardTitle: gradForm.boardTitle || gradForm.title,
        boardSubtitle: gradForm.boardSubtitle,
        ceremonyDate: gradForm.ceremonyDate,
        accent: gradForm.accent,
        isPublic: gradForm.isPublic,
        submissionsOpen: gradForm.submissionsOpen,
        workshop: gradForm.workshop || null,
        block: gradForm.block || null,
        importFromWorkshop: !gradForm.id && gradForm.importFromWorkshop && Boolean(gradForm.workshop || gradForm.block),
      },
      gradForm.id || undefined,
    );
    modalOpen.value = false;
    say(gradForm.id ? "Bloque de graduación actualizado." : `Bloque "${saved.title}" creado.`);
    await loadAll(true);
    await openDetail(saved, true);
  } catch (err) {
    gradError.value = err instanceof Error ? err.message : "No se pudo guardar el bloque.";
  } finally {
    savingGrad.value = false;
  }
}

async function toggleGradFlag(field: "isPublic" | "submissionsOpen", value: boolean) {
  if (!activeGraduation.value) return;
  try {
    const updated = await props.api.saveGraduation({ [field]: value }, activeGraduation.value.id);
    activeGraduation.value = { ...activeGraduation.value, ...updated };
    say(
      field === "isPublic"
        ? value
          ? "La pizarra tecnológica ahora es pública."
          : "La pizarra quedó oculta del listado público."
        : value
          ? "Los alumnos asignados ya pueden subir su foto y su texto desde su campus."
          : "Se cerró la recepción de fotos y textos de los alumnos.",
    );
  } catch (err) {
    say(err instanceof Error ? err.message : "No se pudo actualizar el estado.", "error");
  }
}

async function deleteGraduation(grad: AcademyGraduation) {
  if (
    !(await askConfirm({
      title: `¿Eliminar "${grad.title}"?`,
      text: "Se borrarán el bloque de graduación y las tarjetas vinculadas en esta pizarra.",
      confirmText: "Eliminar",
      tone: "danger",
    }))
  )
    return;
  try {
    await props.api.removeGraduation(grad.id);
    say("Bloque de graduación eliminado.");
    if (selectedId.value === grad.id) closeDetail();
    else await loadAll(true);
  } catch (err) {
    say(err instanceof Error ? err.message : "No se pudo eliminar.", "error");
  }
}

async function bindSingleStudent() {
  if (!activeGraduation.value || !assignStudentId.value) return;
  assigning.value = true;
  try {
    const res = await props.api.assignGraduationStudents(activeGraduation.value.id, {
      students: [assignStudentId.value],
    });
    activeGraduation.value = res.graduation;
    entries.value = res.entries;
    assignStudentId.value = 0;
    say("Estudiante amarrado al bloque de graduación. Ya verá la pestaña «Mi Graduación» en su campus.");
  } catch (err) {
    say(err instanceof Error ? err.message : "No se pudo asignar al estudiante.", "error");
  } finally {
    assigning.value = false;
  }
}

async function importCohortStudents() {
  if (!activeGraduation.value || (!assignWorkshopKey.value && !assignBlockId.value)) return;
  assigning.value = true;
  try {
    const res = await props.api.assignGraduationStudents(activeGraduation.value.id, {
      workshop: assignWorkshopKey.value || undefined,
      block: assignBlockId.value || undefined,
    });
    activeGraduation.value = res.graduation;
    entries.value = res.entries;
    say(`${res.added} ${res.added === 1 ? "estudiante amarrado" : "estudiantes amarrados"} al bloque de graduación.`);
  } catch (err) {
    say(err instanceof Error ? err.message : "No se pudo importar la cohorte.", "error");
  } finally {
    assigning.value = false;
  }
}

function openEntryEditor(entry: AcademyGraduationEntry) {
  Object.assign(entryForm, {
    id: entry.id,
    studentName: entry.student?.fullName || "Estudiante",
    studentEmail: entry.student?.email || "",
    photoId: entry.photoId,
    photoPreview: photoFullUrl(entry.photoUrl),
    tagline: entry.tagline || "Camper Graduado",
    roleTitle: entry.roleTitle || "Fullstack Developer",
    message: entry.message || "",
    frameStyle: entry.frameStyle || "polaroid",
    doodle: entry.doodle || "cohete",
    tilt: entry.tilt ?? -3,
  });
  entryError.value = "";
  entryModalOpen.value = true;
}

async function uploadEntryPhoto(file: File | undefined | null) {
  if (!file) return;
  if (!/\.(jpe?g|png|webp)$/i.test(file.name)) {
    entryError.value = "Sube una fotografía en formato JPG, PNG o WebP.";
    return;
  }
  entryError.value = "";
  entryUploading.value = 0;
  const wait = startBusy("Subiendo fotografía de graduación", file.name);
  try {
    const uploaded = await props.api.uploadAcademyFile(file, "graduation", (pct) => {
      entryUploading.value = pct;
      wait.update(`${file.name} · ${pct}%`);
    });
    entryForm.photoId = uploaded.id;
    entryForm.photoPreview = URL.createObjectURL(file);
  } catch (err) {
    entryError.value = err instanceof Error ? err.message : "No se pudo subir la fotografía.";
  } finally {
    wait.done();
    entryUploading.value = null;
  }
}

async function saveEntryEditor() {
  if (!activeGraduation.value || !entryForm.id) return;
  entryError.value = "";
  entrySaving.value = true;
  try {
    const updated = await props.api.updateGraduationEntry(activeGraduation.value.id, entryForm.id, {
      photo: entryForm.photoId,
      tagline: entryForm.tagline,
      roleTitle: entryForm.roleTitle,
      message: entryForm.message,
      frameStyle: entryForm.frameStyle,
      doodle: entryForm.doodle,
      tilt: entryForm.tilt,
    });
    const idx = entries.value.findIndex((e) => e.id === updated.id);
    if (idx >= 0) entries.value[idx] = updated;
    entryModalOpen.value = false;
    say(`Recuerdo de ${entryForm.studentName} actualizado en la pizarra.`);
    await openDetail(activeGraduation.value, true);
  } catch (err) {
    entryError.value = err instanceof Error ? err.message : "No se pudo guardar el recuerdo.";
  } finally {
    entrySaving.value = false;
  }
}

async function unbindStudent(entry: AcademyGraduationEntry) {
  if (!activeGraduation.value) return;
  if (
    !(await askConfirm({
      title: `¿Quitar a ${entry.student?.fullName || "este alumno"} de la graduación?`,
      text: "Se eliminará su foto y su tarjeta de esta pizarra de graduación.",
      confirmText: "Quitar",
      tone: "danger",
    }))
  )
    return;
  try {
    await props.api.removeGraduationEntry(activeGraduation.value.id, entry.id);
    say("Estudiante retirado del bloque de graduación.");
    await openDetail(activeGraduation.value, true);
  } catch (err) {
    say(err instanceof Error ? err.message : "No se pudo quitar al estudiante.", "error");
  }
}

onMounted(() => void loadAll());
</script>

<template>
  <section class="ac grad-admin">
    <!-- VISTA DETALLE DE UN BLOQUE DE GRADUACIÓN -->
    <template v-if="activeGraduation">
      <button type="button" class="link-action grad-admin__back" @click="closeDetail">
        ← Todos los bloques de graduación
      </button>

      <header class="hero" :style="{ '--accent': activeGraduation.accent }">
        <span class="hero__orb" aria-hidden="true"></span>
        <div class="hero__copy">
          <div class="hero__chips">
            <span class="chip">{{ activeGraduation.code }}</span>
            <span class="chip chip--soft">{{ activeGraduation.program === "codeup" ? "CODEUP" : "AI ACADEMY" }}</span>
            <span class="chip" :class="activeGraduation.isPublic ? 'chip--ok' : 'chip--warn'">
              {{ activeGraduation.isPublic ? "Pizarra pública" : "Pizarra privada" }}
            </span>
            <span class="chip" :class="activeGraduation.submissionsOpen ? 'chip--ok' : 'chip--warn'">
              {{ activeGraduation.submissionsOpen ? "Recepción abierta" : "Recepción cerrada" }}
            </span>
          </div>
          <h1>{{ activeGraduation.title }}</h1>
          <p>
            <strong>Título en pizarra:</strong> “{{ activeGraduation.boardTitle }}”
            <template v-if="activeGraduation.cohortLabel"> · {{ activeGraduation.cohortLabel }}</template>
          </p>
          <div class="hero__bar">
            <label class="toggle">
              <input
                type="checkbox"
                :checked="activeGraduation.submissionsOpen"
                @change="toggleGradFlag('submissionsOpen', ($event.target as HTMLInputElement).checked)"
              />
              Permitir que los alumnos suban su foto y texto
            </label>
            <label class="toggle">
              <input
                type="checkbox"
                :checked="activeGraduation.isPublic"
                @change="toggleGradFlag('isPublic', ($event.target as HTMLInputElement).checked)"
              />
              Visible en /graduaciones/
            </label>
          </div>
        </div>

        <div class="hero__right">
          <dl class="hero__stats">
            <div>
              <dt>{{ entries.length }}</dt>
              <dd>alumnos en el bloque</dd>
            </div>
            <div>
              <dt>{{ entries.filter((e) => e.isComplete).length }}</dt>
              <dd>con foto y texto</dd>
            </div>
          </dl>
          <div class="hero__cta">
            <a class="primary-action" :href="`/graduaciones/${activeGraduation.slug}/`" target="_blank" rel="noopener">
              Abrir Pizarra Tecnológica ↗
            </a>
            <button type="button" class="ghost-action" @click="openEditModal(activeGraduation)">
              Configurar pizarra
            </button>
          </div>
        </div>
      </header>

      <!-- PANEL 1: AMARRAR ALUMNOS A LA GRADUACIÓN -->
      <section class="panel" :style="{ '--accent': activeGraduation.accent }">
        <div class="panel__head">
          <div>
            <h3>Amarrar alumnos a este bloque de graduación</h3>
            <p>
              Solo los alumnos asignados a este bloque verán la pestaña <strong>Mi Graduación</strong> en su campus para
              subir su única fotografía y su único mensaje.
            </p>
          </div>
          <button type="button" class="link-action" @click="emit('users')">+ Crear cuenta de estudiante en Usuarios</button>
        </div>

        <div class="assign-grid">
          <form class="assign-box" @submit.prevent="bindSingleStudent">
            <strong>Asignar alumno individual</strong>
            <div class="assign-box__row">
              <select v-model.number="assignStudentId" :disabled="!availableStudents.length" aria-label="Elegir estudiante">
                <option :value="0">
                  {{
                    availableStudents.length
                      ? `Elige un estudiante (${availableStudents.length} disponibles)`
                      : "Todos los estudiantes registrados ya están en este bloque"
                  }}
                </option>
                <option v-for="person in availableStudents" :key="person.id" :value="person.id">
                  {{ person.fullName }} · {{ person.email }}
                </option>
              </select>
              <button type="submit" class="primary-action" :disabled="assigning || !assignStudentId">
                + Amarrar alumno
              </button>
            </div>
          </form>

          <form class="assign-box" @submit.prevent="importCohortStudents">
            <strong>Importar cohorte completa de un módulo o taller</strong>
            <div class="assign-box__row">
              <select v-model="assignWorkshopKey" aria-label="Elegir módulo o taller" @change="assignBlockId = 0">
                <option value="">Elige módulo o taller…</option>
                <option v-for="w in workshops" :key="w.key" :value="w.key">
                  [{{ w.program === "codeup" ? "CodeUp" : "IA" }} · {{ w.code }}] {{ w.title }}
                </option>
              </select>
              <select v-if="blocksForAssign.length" v-model.number="assignBlockId" aria-label="Elegir bloque">
                <option :value="0">Todos los bloques</option>
                <option v-for="b in blocksForAssign" :key="b.id" :value="b.id">{{ b.name }}</option>
              </select>
              <button type="submit" class="ghost-action" :disabled="assigning || !assignWorkshopKey">
                Importar cohorte
              </button>
            </div>
          </form>
        </div>
      </section>

      <!-- PANEL 2: TARJETAS DE LOS ALUMNOS EN LA PIZARRA -->
      <section class="panel" :style="{ '--accent': activeGraduation.accent }">
        <div class="panel__head">
          <div>
            <h3>Fotografías y mensajes de los alumnos ({{ entries.length }})</h3>
            <p>
              Cada alumno tiene derecho a <strong>1 fotografía y 1 mensaje</strong>. Puedes previsualizar lo que han
              subido o ayudarles a cargar su recuerdo desde aquí.
            </p>
          </div>
          <div class="seg" role="group" aria-label="Filtrar alumnos">
            <button type="button" :class="{ active: entryFilter === 'all' }" @click="entryFilter = 'all'">
              Todos <i>{{ entries.length }}</i>
            </button>
            <button type="button" :class="{ active: entryFilter === 'ready' }" @click="entryFilter = 'ready'">
              Listos en pizarra <i>{{ entries.filter((e) => e.isComplete).length }}</i>
            </button>
            <button type="button" :class="{ active: entryFilter === 'pending' }" @click="entryFilter = 'pending'">
              Pendientes <i>{{ entries.filter((e) => !e.isComplete).length }}</i>
            </button>
          </div>
        </div>

        <div v-if="detailLoading" class="state"><i aria-hidden="true"></i><p>Cargando alumnos del bloque…</p></div>
        <div v-else-if="!filteredEntries.length" class="empty">
          <b><AcademyIcon name="pizarra" :size="26" /></b>
          <strong>No hay alumnos en este filtro</strong>
          Amarra estudiantes con el panel superior para que suban su foto y su mensaje a la pizarra.
        </div>

        <div v-else class="entry-grid">
          <article
            v-for="entry in filteredEntries"
            :key="entry.id"
            class="ecard"
            :class="{ 'is-ready': entry.isComplete }"
          >
            <div class="ecard__media" @click="openEntryEditor(entry)">
              <img
                v-if="entry.hasPhoto && entry.photoUrl"
                :src="photoFullUrl(entry.photoUrl)"
                :alt="entry.student?.fullName || 'Foto de graduación'"
                loading="lazy"
              />
              <div v-else class="ecard__placeholder">
                <span>{{ initials(entry.student?.fullName || "C") }}</span>
                <small>Sin fotografía subida todavía</small>
              </div>
              <span class="ecard__badge" :class="entry.isComplete ? 'chip--ok' : 'chip--warn'">
                {{ entry.isComplete ? "En pizarra" : "Pendiente" }}
              </span>
              <span class="ecard__style">{{ entry.frameStyle }} · {{ entry.doodle }}</span>
            </div>

            <div class="ecard__body">
              <div class="ecard__who">
                <strong>{{ entry.student?.fullName }}</strong>
                <small>{{ entry.student?.email }}</small>
              </div>
              <div v-if="entry.tagline || entry.roleTitle" class="ecard__tags">
                <span v-if="entry.tagline" class="chip chip--soft">“{{ entry.tagline }}”</span>
                <span v-if="entry.roleTitle" class="ecard__role">{{ entry.roleTitle }}</span>
              </div>
              <p class="ecard__msg">
                {{ entry.message || "El alumno aún no ha escrito su mensaje para la pizarra tecnológica." }}
              </p>
              <div class="ecard__actions">
                <button type="button" class="ghost-action ghost-action--small" @click="openEntryEditor(entry)">
                  {{ entry.isComplete ? "Editar foto y texto" : "Subir foto y texto" }}
                </button>
                <button
                  type="button"
                  class="ghost-action ghost-action--small ghost-action--danger"
                  @click="unbindStudent(entry)"
                >
                  Quitar
                </button>
              </div>
            </div>
          </article>
        </div>
      </section>
    </template>

    <!-- VISTA LISTADO DE BLOQUES DE GRADUACIÓN -->
    <template v-else>
      <header class="page-heading">
        <div>
          <p>CAMPUSLANDS / GRADUACIONES Y PIZARRA TECNOLÓGICA</p>
          <h1>Bloques de graduación y pizarras en vivo</h1>
          <span>
            Crea bloques de graduación, amarra a los campers de cada promoción y deja que cada estudiante suba su foto y
            su mensaje para dibujarse en vivo sobre la Pizarra Tecnológica de Campuslands.
          </span>
        </div>
        <div class="grad-admin__top-actions">
          <a class="ghost-action" href="/graduaciones/" target="_blank" rel="noopener">Ver pizarras públicas ↗</a>
          <button type="button" class="primary-action" @click="openCreateModal">+ Nuevo bloque de graduación</button>
        </div>
      </header>

      <div v-if="loading" class="state"><i aria-hidden="true"></i><p>Cargando bloques de graduación…</p></div>
      <div v-else-if="error" class="state">
        <p class="error">{{ error }}</p>
        <button type="button" class="ghost-action" @click="loadAll()">Reintentar</button>
      </div>

      <template v-else>
        <dl class="stats">
          <div>
            <dt>{{ totals.blocks }}</dt>
            <dd>bloques de graduación</dd>
          </div>
          <div class="is-blue">
            <dt>{{ totals.students }}</dt>
            <dd>graduandos asignados</dd>
          </div>
          <div class="is-green">
            <dt>{{ totals.submitted }}</dt>
            <dd>fotos y textos en pizarra</dd>
          </div>
          <div class="is-violet">
            <dt>{{ Math.max(0, totals.students - totals.submitted) }}</dt>
            <dd>pendientes por subir</dd>
          </div>
        </dl>

        <div class="grad-admin__bar">
          <div class="seg" role="group" aria-label="Filtrar por programa">
            <button type="button" :class="{ active: programFilter === 'all' }" @click="programFilter = 'all'">
              Todas <i>{{ graduations.length }}</i>
            </button>
            <button type="button" :class="{ active: programFilter === 'codeup' }" @click="programFilter = 'codeup'">
              CodeUp <i>{{ graduations.filter((g) => g.program === "codeup").length }}</i>
            </button>
            <button
              type="button"
              :class="{ active: programFilter === 'ai-academy' }"
              @click="programFilter = 'ai-academy'"
            >
              AI Academy <i>{{ graduations.filter((g) => g.program === "ai-academy").length }}</i>
            </button>
          </div>
        </div>

        <div class="grad-grid">
          <article
            v-for="grad in filteredGraduations"
            :key="grad.id"
            class="gcard"
            :style="{ '--accent': grad.accent }"
          >
            <span class="gcard__glow" aria-hidden="true"></span>
            <div class="gcard__top">
              <span class="chip">{{ grad.code }}</span>
              <span class="chip chip--soft">{{ grad.program === "codeup" ? "CODEUP" : "AI ACADEMY" }}</span>
              <span class="chip" :class="grad.submissionsOpen ? 'chip--ok' : 'chip--warn'">
                {{ grad.submissionsOpen ? "Recepción abierta" : "Cerrada" }}
              </span>
            </div>

            <strong class="gcard__title" @click="openDetail(grad)">{{ grad.title }}</strong>
            <span class="gcard__board">Pizarra: “{{ grad.boardTitle }}”</span>
            <span v-if="grad.cohortLabel" class="gcard__sub">{{ grad.cohortLabel }}</span>

            <div v-if="grad.previewPhotos?.length" class="gcard__thumbs">
              <img
                v-for="(p, idx) in grad.previewPhotos"
                :key="idx"
                :src="photoFullUrl(p)"
                alt=""
                loading="lazy"
              />
              <span v-if="(grad.counts?.submitted ?? 0) > grad.previewPhotos.length" class="gcard__more">
                +{{ (grad.counts?.submitted ?? 0) - grad.previewPhotos.length }}
              </span>
            </div>

            <div class="gcard__metrics">
              <span><b>{{ grad.counts?.students ?? 0 }}</b>graduandos</span>
              <span><b>{{ grad.counts?.submitted ?? 0 }}</b>en pizarra</span>
              <span><b>{{ grad.counts?.pending ?? 0 }}</b>pendientes</span>
            </div>

            <div class="gcard__actions">
              <button type="button" class="primary-action" @click="openDetail(grad)">
                Administrar alumnos ({{ grad.counts?.students ?? 0 }})
              </button>
              <a class="ghost-action" :href="`/graduaciones/${grad.slug}/`" target="_blank" rel="noopener">
                Ver Pizarra ↗
              </a>
              <button
                type="button"
                class="ghost-action ghost-action--small ghost-action--danger"
                title="Eliminar bloque"
                @click="deleteGraduation(grad)"
              >
                ×
              </button>
            </div>
          </article>

          <button type="button" class="gcard gcard--new" @click="openCreateModal">
            <span class="gcard__plus" aria-hidden="true">+</span>
            <strong>Crear bloque de graduación</strong>
            <span>
              Amarra un grupo de alumnos a su propia Pizarra Tecnológica para que suban su foto y su mensaje de
              graduación.
            </span>
          </button>
        </div>
      </template>
    </template>

    <!-- MODAL CREAR / EDITAR BLOQUE DE GRADUACIÓN -->
    <transition name="modal">
      <div
        v-if="modalOpen"
        class="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-grad-title"
        @click.self="modalOpen = false"
      >
        <form class="modal__card" :style="{ '--accent': gradForm.accent }" @submit.prevent="saveGraduationForm">
          <h3 id="modal-grad-title">{{ gradForm.id ? "Configurar bloque de graduación" : "Nuevo bloque de graduación" }}</h3>
          <p>
            Define la identidad de la promoción y el título caligráfico que se dibujará en vivo en la Pizarra
            Tecnológica.
          </p>

          <div class="grid-2">
            <label class="field">
              Nombre del bloque de graduación
              <input
                v-model="gradForm.title"
                maxlength="140"
                placeholder="Ej. Cohorte Orbital I · Graduación CodeUp"
                required
                @input="syncSlug"
              />
            </label>
            <label class="field">
              Código
              <input v-model="gradForm.code" maxlength="24" placeholder="GRAD.01" required />
            </label>
          </div>

          <div class="grid-2" style="margin-top: 12px">
            <label class="field">
              Programa
              <select v-model="gradForm.program">
                <option value="codeup">CodeUp · Sé un Camper</option>
                <option value="ai-academy">AI Academy · Talleres IA</option>
              </select>
            </label>
            <label class="field">
              Ruta pública de la pizarra (slug)
              <input v-model="gradForm.slug" maxlength="140" placeholder="cohorte-orbital-1-codeup" required />
            </label>
          </div>

          <div class="grid-2" style="margin-top: 12px">
            <label class="field">
              Título caligráfico en la pizarra
              <input v-model="gradForm.boardTitle" maxlength="140" placeholder="Our Coding Adventure · Orbital I" />
              <small>Se traza con efecto de tiza luminosa en la cabecera de la pizarra.</small>
            </label>
            <label class="field">
              Promoción / etiqueta de cohorte
              <input v-model="gradForm.cohortLabel" maxlength="100" placeholder="Promoción Noviembre 2026 · Guatemala" />
            </label>
          </div>

          <label class="field" style="margin-top: 12px">
            Subtítulo de la pizarra
            <textarea
              v-model="gradForm.boardSubtitle"
              maxlength="240"
              rows="2"
              placeholder="Frase que acompaña el título principal de la pizarra."
            ></textarea>
          </label>

          <div class="grid-2" style="margin-top: 12px">
            <label class="field">
              Fecha de graduación
              <input v-model="gradForm.ceremonyDate" type="date" />
            </label>
            <div class="field">
              Color de tiza principal
              <div class="swatches">
                <button
                  v-for="tone in PALETTE"
                  :key="tone"
                  type="button"
                  :style="{ background: tone }"
                  :class="{ active: gradForm.accent === tone }"
                  @click="gradForm.accent = tone"
                ></button>
                <input v-model="gradForm.accent" type="color" aria-label="Color personalizado" />
              </div>
            </div>
          </div>

          <div v-if="!gradForm.id" class="import-box" style="margin-top: 14px">
            <label class="field">
              Vincular o importar alumnos de un módulo/taller (opcional)
              <select v-model="gradForm.workshop" @change="gradForm.block = 0">
                <option value="">Elegir alumnos manualmente después</option>
                <option v-for="w in workshops" :key="w.key" :value="w.key">
                  [{{ w.program === "codeup" ? "CodeUp" : "IA" }} · {{ w.code }}] {{ w.title }}
                </option>
              </select>
            </label>
            <label v-if="blocksForGradForm.length" class="field" style="margin-top: 10px">
              Cohorte / bloque específico
              <select v-model.number="gradForm.block">
                <option :value="0">Todos los bloques del módulo</option>
                <option v-for="b in blocksForGradForm" :key="b.id" :value="b.id">{{ b.name }}</option>
              </select>
            </label>
          </div>

          <div style="display: flex; flex-wrap: wrap; gap: 18px; margin-top: 16px">
            <label class="toggle">
              <input v-model="gradForm.submissionsOpen" type="checkbox" /> Recepción abierta para alumnos
            </label>
            <label class="toggle">
              <input v-model="gradForm.isPublic" type="checkbox" /> Pizarra pública
            </label>
          </div>

          <p v-if="gradError" class="error" style="margin-top: 12px">{{ gradError }}</p>
          <div class="form-actions">
            <button type="button" class="ghost-action" @click="modalOpen = false">Cancelar</button>
            <button type="submit" class="primary-action" :disabled="savingGrad">
              {{ savingGrad ? "Guardando…" : gradForm.id ? "Guardar cambios" : "Crear bloque de graduación" }}
            </button>
          </div>
        </form>
      </div>
    </transition>

    <!-- MODAL SUBIR / EDITAR FOTO Y TEXTO DE UN ALUMNO -->
    <transition name="modal">
      <div
        v-if="entryModalOpen"
        class="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-entry-title"
        @click.self="entryModalOpen = false"
      >
        <form class="modal__card" :style="{ '--accent': activeGraduation?.accent || '#2CAAFF' }" @submit.prevent="saveEntryEditor">
          <h3 id="modal-entry-title">Recuerdo de {{ entryForm.studentName }}</h3>
          <p>{{ entryForm.studentEmail }} · 1 fotografía y 1 mensaje para la Pizarra Tecnológica.</p>

          <div class="entry-editor-photo">
            <div v-if="entryForm.photoPreview" class="entry-editor-photo__preview">
              <img :src="entryForm.photoPreview" :alt="entryForm.studentName" />
              <label class="ghost-action ghost-action--small">
                Cambiar fotografía
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  hidden
                  @change="uploadEntryPhoto(($event.target as HTMLInputElement).files?.[0])"
                />
              </label>
            </div>
            <label
              v-else
              class="drop"
              @dragover.prevent
              @drop.prevent="uploadEntryPhoto($event.dataTransfer?.files?.[0])"
            >
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                @change="uploadEntryPhoto(($event.target as HTMLInputElement).files?.[0])"
              />
              <span class="drop__icon" aria-hidden="true"><AcademyIcon name="subir" /></span>
              <strong>Arrastra la fotografía del alumno o <u>elígela</u></strong>
              <small>JPG, PNG o WebP (máx. 12 MB)</small>
            </label>
          </div>

          <div class="grid-2" style="margin-top: 12px">
            <label class="field">
              Etiqueta de tiza junto a la foto (máx. 48)
              <input v-model="entryForm.tagline" maxlength="48" placeholder="Ej. First Deploy Live!" />
            </label>
            <label class="field">
              Rol / especialidad
              <input v-model="entryForm.roleTitle" maxlength="70" placeholder="Ej. Fullstack Developer · React & Node" />
            </label>
          </div>

          <label class="field" style="margin-top: 12px">
            Mensaje de graduación en la pizarra (máx. 260 caracteres)
            <textarea
              v-model="entryForm.message"
              maxlength="260"
              rows="3"
              placeholder="El mensaje personal del alumno que se escribirá a mano en la pizarra…"
              required
            ></textarea>
            <small>{{ entryForm.message.length }}/260 caracteres</small>
          </label>

          <div class="grid-2" style="margin-top: 12px">
            <label class="field">
              Estilo de marco dibujado en tiza
              <select v-model="entryForm.frameStyle">
                <option v-for="opt in FRAME_OPTIONS" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </label>
            <label class="field">
              Doodle tecnológico
              <select v-model="entryForm.doodle">
                <option v-for="opt in DOODLE_OPTIONS" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </label>
          </div>

          <p v-if="entryError" class="error" style="margin-top: 12px">{{ entryError }}</p>
          <div class="form-actions">
            <button type="button" class="ghost-action" @click="entryModalOpen = false">Cancelar</button>
            <button type="submit" class="primary-action" :disabled="entrySaving || entryUploading !== null">
              {{ entrySaving ? "Guardando…" : "Guardar en la pizarra" }}
            </button>
          </div>
        </form>
      </div>
    </transition>
  </section>
</template>

<style scoped src="./academy-admin.css"></style>
<style scoped>
.grad-admin { padding-bottom: 80px; }
.grad-admin__top-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.grad-admin__bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; }
.grad-admin__back { display: inline-flex; margin-bottom: 16px; font-size: 13px; }

.hero { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 22px; align-items: center; padding: 26px; margin-bottom: 18px; overflow: hidden; border: 1px solid color-mix(in srgb, var(--accent) 42%, transparent); border-radius: 24px; background: var(--card); isolation: isolate; }
.hero__orb { position: absolute; top: -45%; right: -12%; z-index: -1; width: 52%; aspect-ratio: 1; border-radius: 50%; background: radial-gradient(circle, color-mix(in srgb, var(--accent) 32%, transparent), transparent 65%); }
.hero__chips { display: flex; flex-wrap: wrap; gap: 8px; }
.hero h1 { margin: 10px 0 6px; font-size: clamp(24px, 3.2vw, 36px); letter-spacing: -0.03em; }
.hero p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
.hero__bar { display: flex; flex-wrap: wrap; gap: 18px; margin-top: 14px; }
.hero__right { display: grid; gap: 14px; justify-items: end; }
.hero__stats { display: flex; gap: 22px; margin: 0; }
.hero__stats dt { font: 800 30px/1 ui-monospace, monospace; }
.hero__stats dd { margin: 4px 0 0; color: var(--muted); font-size: 11px; }
.hero__cta { display: flex; flex-wrap: wrap; gap: 10px; }

.grad-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 350px), 1fr)); gap: 16px; }
.gcard { position: relative; display: flex; flex-direction: column; gap: 11px; min-height: 300px; padding: 22px; overflow: hidden; border: 1px solid var(--line); border-radius: 24px; color: #fff; background: var(--card); isolation: isolate; transition: transform 0.25s, border-color 0.25s, box-shadow 0.25s; }
.gcard:hover { transform: translateY(-4px); border-color: color-mix(in srgb, var(--accent) 55%, transparent); box-shadow: 0 24px 55px rgba(0, 0, 30, 0.45); }
.gcard__glow { position: absolute; top: -40%; right: -25%; z-index: -1; width: 75%; aspect-ratio: 1; border-radius: 50%; background: radial-gradient(circle, color-mix(in srgb, var(--accent) 28%, transparent), transparent 65%); }
.gcard__top { display: flex; flex-wrap: wrap; gap: 7px; }
.gcard__title { font-size: 21px; line-height: 1.15; letter-spacing: -0.025em; cursor: pointer; }
.gcard__board { color: #9ad8ff; font-size: 13px; font-weight: 700; }
.gcard__sub { color: var(--muted); font-size: 12px; }
.gcard__thumbs { display: flex; align-items: center; gap: 6px; margin-top: 4px; }
.gcard__thumbs img { width: 42px; height: 42px; object-fit: cover; border-radius: 10px; border: 1.5px solid rgba(255, 255, 255, 0.25); }
.gcard__more { display: grid; width: 42px; height: 42px; place-content: center; border-radius: 10px; background: rgba(87, 187, 255, 0.14); font: 800 12px/1 ui-monospace, monospace; }
.gcard__metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: auto; padding-top: 12px; border-top: 1px solid rgba(255, 255, 255, 0.08); }
.gcard__metrics span { display: grid; gap: 3px; color: var(--muted); font-size: 11px; }
.gcard__metrics b { color: #fff; font: 800 20px/1 ui-monospace, monospace; }
.gcard__actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
.gcard__actions .primary-action { flex: 1; min-height: 38px; font-size: 13px; }
.gcard--new { align-items: center; justify-content: center; text-align: center; border-style: dashed; border-color: rgba(87, 187, 255, 0.32); background: rgba(87, 187, 255, 0.03); cursor: pointer; }
.gcard__plus { display: grid; width: 56px; height: 56px; place-content: center; border-radius: 18px; color: #021a21; background: linear-gradient(135deg, #50c8ff, #00d9a4); font: 300 38px/1 system-ui, sans-serif; }

.assign-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 14px; }
.assign-box { display: grid; gap: 10px; padding: 16px; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 16px; background: rgba(2, 9, 34, 0.55); }
.assign-box strong { font-size: 13px; color: #d8f0ff; }
.assign-box__row { display: flex; flex-wrap: wrap; gap: 8px; }
.assign-box__row select { flex: 1; min-width: 180px; min-height: 40px; padding: 0 12px; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 10px; color: #fff; background: var(--field); font: inherit; font-size: 13px; }

.entry-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 285px), 1fr)); gap: 16px; }
.ecard { display: flex; flex-direction: column; overflow: hidden; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 20px; background: rgba(2, 9, 34, 0.65); transition: transform 0.25s, border-color 0.25s; }
.ecard.is-ready { border-color: rgba(0, 217, 164, 0.32); }
.ecard:hover { transform: translateY(-3px); border-color: var(--accent); }
.ecard__media { position: relative; aspect-ratio: 16 / 11; overflow: hidden; background: #040a1e; cursor: pointer; }
.ecard__media img { width: 100%; height: 100%; object-fit: cover; }
.ecard__placeholder { display: grid; height: 100%; place-content: center; justify-items: center; gap: 8px; color: var(--muted); }
.ecard__placeholder span { display: grid; width: 52px; height: 52px; place-content: center; border-radius: 16px; color: #030b28; background: linear-gradient(135deg, var(--accent), #00d9a4); font-weight: 900; font-size: 18px; }
.ecard__badge { position: absolute; top: 10px; left: 10px; }
.ecard__style { position: absolute; right: 10px; bottom: 10px; padding: 4px 8px; border-radius: 999px; color: #fff; background: rgba(2, 8, 28, 0.78); font: 700 10px/1 ui-monospace, monospace; }
.ecard__body { display: flex; flex: 1; flex-direction: column; gap: 9px; padding: 15px; }
.ecard__who strong { display: block; font-size: 15px; }
.ecard__who small { color: var(--muted); font-size: 11px; }
.ecard__tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ecard__role { color: #9ad8ff; font-size: 11px; font-weight: 700; }
.ecard__msg { margin: 0; color: rgba(255, 255, 255, 0.85); font-size: 12.5px; line-height: 1.55; }
.ecard__actions { display: flex; justify-content: space-between; gap: 8px; margin-top: auto; padding-top: 10px; border-top: 1px solid rgba(255, 255, 255, 0.07); }

.swatches { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 44px; }
.swatches button { width: 26px; height: 26px; border: 2px solid transparent; border-radius: 50%; cursor: pointer; }
.swatches button.active { border-color: #fff; transform: scale(1.12); }
.swatches input { width: 32px; height: 32px; padding: 0; border: 0; background: none; cursor: pointer; }

.entry-editor-photo { margin-top: 10px; }
.entry-editor-photo__preview { display: flex; align-items: center; gap: 14px; padding: 12px; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 16px; background: rgba(2, 9, 34, 0.6); }
.entry-editor-photo__preview img { width: 88px; height: 88px; object-fit: cover; border-radius: 14px; }

@media (max-width: 820px) {
  .hero { grid-template-columns: 1fr; }
  .hero__right { justify-items: start; }
}
</style>
