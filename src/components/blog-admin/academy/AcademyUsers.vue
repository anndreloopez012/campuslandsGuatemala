<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import type {
  AcademyGraduation,
  AcademyPerson,
  AcademyWorkshop,
  BlogAdminApi,
  GraduationDoodle,
  GraduationFrameStyle,
} from "../../../lib/blog-admin";
import AcademyIcon from "./AcademyIcon.vue";
import { askConfirm, showCopy } from "../../../lib/dialogs";
import { startBusy } from "../../../lib/busy";

const props = defineProps<{ api: BlogAdminApi; workshops: AcademyWorkshop[] }>();
const emit = defineEmits<{
  (e: "notice", message: string, type?: "success" | "error"): void;
  (e: "changed"): void;
}>();

type Role = "student" | "admin";
const role = ref<Role>("student");
const loading = ref(true);
const error = ref("");
const users = ref<AcademyPerson[]>([]);
const graduations = ref<AcademyGraduation[]>([]);
const canManageAdmins = ref(false);
const search = ref("");
const filter = ref<"todos" | "activos" | "pendientes" | "bloqueados">("todos");
const programFilter = ref<"todos" | "ai-academy" | "codeup" | "sin-asignar">("todos");
const busy = ref(false);
const uploadingPhoto = ref(false);

const aiWorkshops = computed(() => props.workshops.filter((item) => (item.program || "ai-academy") !== "codeup"));
const codeupWorkshops = computed(() => props.workshops.filter((item) => item.program === "codeup"));

const FRAME_STYLES: { value: GraduationFrameStyle; label: string }[] = [
  { value: "polaroid", label: "Polaroid clásica" },
  { value: "doble-trazo", label: "Doble trazo en tiza" },
  { value: "sello-puntos", label: "Postal punteada" },
  { value: "esquinas-tech", label: "Esquinas en escuadra" },
];

const DOODLES: { value: GraduationDoodle; label: string }[] = [
  { value: "cohete", label: "Cohete" },
  { value: "codigo", label: "Código" },
  { value: "terminal", label: "Terminal" },
  { value: "planeta", label: "Planeta" },
  { value: "trofeo", label: "Trofeo" },
  { value: "rayo", label: "Rayo" },
  { value: "cafe", label: "Café" },
  { value: "corazon", label: "Corazón" },
  { value: "estrella", label: "Estrella" },
  { value: "brujula", label: "Brújula" },
];

const say = (message: string, type: "success" | "error" = "success") => emit("notice", message, type);
const problem = (value: unknown, fallback: string) => (value instanceof Error ? value.message : fallback);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "?";
const accentOf = (key: string) => props.workshops.find((item) => item.key === key)?.accent || "#7A3CFF";
const photoFullUrl = (path?: string) => (!path ? "" : /^https?:\/\//i.test(path) ? path : `${props.api.cmsUrl}${path.startsWith("/") ? "" : "/"}${path}`);

const visible = computed(() => users.value
  .filter((person) => `${person.fullName} ${person.email}`.toLowerCase().includes(search.value.trim().toLowerCase()))
  .filter((person) => filter.value === "todos"
    || (filter.value === "bloqueados" && person.blocked)
    || (filter.value === "pendientes" && !person.blocked && person.mustChangePassword)
    || (filter.value === "activos" && !person.blocked && !person.mustChangePassword))
  .filter((person) => {
    if (role.value !== "student" || programFilter.value === "todos") return true;
    const enrolled = person.workshops ?? [];
    if (programFilter.value === "sin-asignar") return enrolled.length === 0;
    if (programFilter.value === "codeup") return enrolled.some((w) => w.program === "codeup");
    return enrolled.some((w) => (w.program || "ai-academy") !== "codeup");
  }));

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const [result, grads] = await Promise.all([
      props.api.academyUsers(role.value),
      role.value === "student"
        ? props.api.graduations("all").then((res) => res?.graduations ?? []).catch(() => [])
        : Promise.resolve([]),
    ]);
    users.value = result.users;
    canManageAdmins.value = result.canManageAdmins;
    graduations.value = grads;
  } catch (value) {
    error.value = problem(value, "No se pudieron cargar las cuentas.");
  } finally {
    loading.value = false;
  }
}

watch(role, () => { search.value = ""; filter.value = "todos"; programFilter.value = "todos"; void load(); });

// Estado del apartado de graduación dentro del usuario del camper
const gradForm = reactive({
  entryId: 0,
  graduationId: 0,
  photoId: null as number | null,
  photoUrl: "",
  tagline: "",
  roleTitle: "",
  message: "",
  frameStyle: "polaroid" as GraduationFrameStyle,
  doodle: "cohete" as GraduationDoodle,
});

function resetGradForm(person?: AcademyPerson | null) {
  const existing = person?.graduations?.[0];
  gradForm.entryId = existing?.entryId ?? 0;
  gradForm.graduationId = existing?.graduationId ?? 0;
  gradForm.photoId = existing?.photoId ?? null;
  gradForm.photoUrl = existing?.photoUrl ? photoFullUrl(existing.photoUrl) : "";
  gradForm.tagline = existing?.tagline || "Camper Graduado";
  gradForm.roleTitle = existing?.roleTitle || "Fullstack Developer · Campuslands";
  gradForm.message = existing?.message || "";
  gradForm.frameStyle = existing?.frameStyle || "polaroid";
  gradForm.doodle = existing?.doodle || "cohete";
}

function onSelectGraduationForUser() {
  if (!editing.value) return;
  const match = (editing.value.graduations ?? []).find((g) => g.graduationId === gradForm.graduationId);
  if (match) {
    gradForm.entryId = match.entryId;
    gradForm.photoId = match.photoId;
    gradForm.photoUrl = match.photoUrl ? photoFullUrl(match.photoUrl) : "";
    gradForm.tagline = match.tagline || "Camper Graduado";
    gradForm.roleTitle = match.roleTitle || "Fullstack Developer · Campuslands";
    gradForm.message = match.message || "";
    gradForm.frameStyle = match.frameStyle || "polaroid";
    gradForm.doodle = match.doodle || "cohete";
  } else {
    gradForm.entryId = 0;
  }
}

async function onUploadCamperGradPhoto(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  uploadingPhoto.value = true;
  const wait = startBusy("Subiendo fotografía del camper", file.name);
  try {
    const uploaded = await props.api.uploadAcademyFile(file, "graduation");
    gradForm.photoId = uploaded.id;
    gradForm.photoUrl = URL.createObjectURL(file);
    say("Fotografía cargada en la ficha del camper.");
  } catch (value) {
    say(problem(value, "No se pudo subir la fotografía."), "error");
  } finally {
    wait.done();
    uploadingPhoto.value = false;
    input.value = "";
  }
}

async function syncCamperGraduation(studentId: number) {
  if (!gradForm.graduationId) return false;
  let targetEntryId = gradForm.entryId;
  if (!targetEntryId) {
    await props.api.assignGraduationStudents(gradForm.graduationId, { students: [studentId] });
    const detail = await props.api.graduationDetail(gradForm.graduationId);
    const createdEntry = detail.entries.find((e) => e.student?.id === studentId);
    targetEntryId = createdEntry?.id ?? 0;
  }
  if (targetEntryId) {
    await props.api.updateGraduationEntry(gradForm.graduationId, targetEntryId, {
      photo: gradForm.photoId,
      message: gradForm.message,
      tagline: gradForm.tagline,
      roleTitle: gradForm.roleTitle,
      frameStyle: gradForm.frameStyle,
      doodle: gradForm.doodle,
    });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- crear y editar
const creating = ref(false);
const form = reactive({ fullName: "", email: "", phone: "", password: "", workshops: [] as string[], blocks: {} as Record<string, number> });
const formError = ref("");
const showPassword = ref(false);
const created = ref<{ fullName: string; email: string; password: string; phone: string; reset?: boolean; active?: boolean; programs?: ("ai-academy" | "codeup")[] } | null>(null);

function programsForKeys(keys: string[]): ("ai-academy" | "codeup")[] {
  const set = new Set<"ai-academy" | "codeup">();
  for (const key of keys) {
    const found = props.workshops.find((w) => w.key === key);
    if (found) set.add(found.program === "codeup" ? "codeup" : "ai-academy");
  }
  return [...set];
}

function toggleGroup(target: string[], list: AcademyWorkshop[], blocksMap?: Record<string, number>) {
  const keys = list.map((w) => w.key);
  const allSelected = keys.length > 0 && keys.every((key) => target.includes(key));
  if (allSelected) {
    for (let i = target.length - 1; i >= 0; i -= 1) {
      if (keys.includes(target[i])) target.splice(i, 1);
    }
  } else {
    for (const w of list) {
      if (!target.includes(w.key)) target.push(w.key);
      if (blocksMap && !blocksMap[w.key] && w.blocks?.[0]?.id) blocksMap[w.key] = w.blocks[0].id;
    }
  }
}

const passwordProblem = (value: string) => (!value ? "" : value.length < 8 || !/[A-Za-z]/.test(value) || !/\d/.test(value) ? "La contraseña necesita al menos 8 caracteres, con letras y números." : "");
function generatePassword() {
  const letters = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
  const pick = (source: string, count: number) => Array.from(crypto.getRandomValues(new Uint32Array(count)), (n) => source[n % source.length]).join("");
  return `${pick(letters, 5)}-${pick("23456789", 3)}-${pick(letters, 4)}`;
}

function openCreate() {
  Object.assign(form, { fullName: "", email: "", phone: "", password: "", workshops: [], blocks: {} });
  resetGradForm(null);
  showPassword.value = false;
  formError.value = "";
  created.value = null;
  creating.value = true;
}

async function create() {
  formError.value = passwordProblem(form.password);
  if (formError.value) return;
  busy.value = true;
  const wait = startBusy("Creando la cuenta", form.fullName);
  try {
    const result = await props.api.createAcademyUser({ ...form, role: role.value });
    if (role.value === "student" && gradForm.graduationId) {
      await syncCamperGraduation(result.id);
    }
    created.value = { fullName: result.fullName, email: result.email, password: result.temporaryPassword, phone: form.phone, active: result.active, programs: programsForKeys(form.workshops) };
    say(role.value === "student" ? "Estudiante creado." : "Administrador creado.");
    emit("changed");
    await load();
  } catch (value) {
    formError.value = problem(value, "No se pudo crear la cuenta.");
  } finally {
    wait.done();
    busy.value = false;
  }
}

const editing = ref<AcademyPerson | null>(null);
const editForm = reactive({ fullName: "", phone: "", password: "", workshops: [] as string[], blocks: {} as Record<string, number> });
const editOriginal = ref<Record<string, { enrollmentId: number; blockId: number }>>({});
const editError = ref("");
const newestBlock = (key: string) => props.workshops.find((item) => item.key === key)?.blocks?.[0]?.id ?? 0;
function openEdit(person: AcademyPerson) {
  editing.value = person;
  editError.value = "";
  showPassword.value = false;
  const current = person.workshops ?? [];
  editOriginal.value = Object.fromEntries(current.map((item) => [item.key, { enrollmentId: item.enrollmentId, blockId: item.block?.id ?? 0 }]));
  Object.assign(editForm, {
    fullName: person.fullName, phone: person.phone, password: "",
    workshops: current.map((item) => item.key),
    blocks: Object.fromEntries(props.workshops.map((item) => [item.key, current.find((entry) => entry.key === item.key)?.block?.id ?? newestBlock(item.key)])),
  });
  resetGradForm(person);
}

const selectedGradSlug = computed(() => graduations.value.find((g) => g.id === gradForm.graduationId)?.slug || "");

async function saveEdit() {
  if (!editing.value) return;
  editError.value = passwordProblem(editForm.password);
  if (editError.value) return;
  const added = editForm.workshops.filter((key) => !editOriginal.value[key]);
  const removed = Object.keys(editOriginal.value).filter((key) => !editForm.workshops.includes(key));
  const moved = editForm.workshops.filter((key) => editOriginal.value[key] && editForm.blocks[key] && editForm.blocks[key] !== editOriginal.value[key].blockId);
  if (removed.length && !await askConfirm({ title: `¿Quitar a ${editing.value.fullName} de ${removed.length === 1 ? "un taller" : `${removed.length} talleres`}?`, text: "Dejará de ver su contenido; sus diplomas se conservan.", confirmText: "Quitar", tone: "danger" })) return;
  busy.value = true;
  const wait = startBusy("Guardando ficha del camper", "Actualizando cuenta, talleres y recuerdo de graduación…");
  try {
    const id = editing.value.id;
    await props.api.updateAcademyUser(id, { fullName: editForm.fullName, phone: editForm.phone });
    if (editForm.password) await props.api.resetAcademyPassword(id, editForm.password);
    for (const key of added) await props.api.enroll({ workshop: key, students: [id], block: editForm.blocks[key] || undefined });
    for (const key of removed) await props.api.removeEnrollment(editOriginal.value[key].enrollmentId);
    for (const key of moved) await props.api.updateEnrollment(editOriginal.value[key].enrollmentId, { block: editForm.blocks[key] });
    const gradSaved = editing.value.role === "student" ? await syncCamperGraduation(id) : false;
    editing.value = null;
    const parts = ["Datos actualizados"];
    if (editForm.password) parts.push("contraseña nueva (cuenta activa)");
    if (added.length) parts.push(`${added.length === 1 ? "1 taller asignado" : `${added.length} talleres asignados`}`);
    if (removed.length) parts.push(`${removed.length === 1 ? "1 taller quitado" : `${removed.length} talleres quitados`}`);
    if (moved.length) parts.push(`${moved.length === 1 ? "1 cambio de bloque" : `${moved.length} cambios de bloque`}`);
    if (gradSaved) parts.push("graduación actualizada en pizarra");
    say(`${parts.join(" · ")}.`);
    emit("changed");
    await load();
  } catch (value) {
    say(problem(value, "No se pudo guardar."), "error");
  } finally {
    wait.done();
    busy.value = false;
  }
}

async function toggleBlock(person: AcademyPerson) {
  const next = !person.blocked;
  if (next && !await askConfirm({ title: `¿Bloquear a ${person.fullName}?`, text: "No podrá iniciar sesión hasta que lo desbloquees.", confirmText: "Bloquear", tone: "danger" })) return;
  try {
    await props.api.updateAcademyUser(person.id, { blocked: next });
    person.blocked = next;
    say(next ? "Cuenta bloqueada." : "Cuenta desbloqueada.");
  } catch (value) {
    say(problem(value, "No se pudo cambiar el estado."), "error");
  }
}

async function resetPassword(person: AcademyPerson) {
  if (!await askConfirm({ title: `¿Nueva contraseña temporal para ${person.fullName}?`, text: "La contraseña actual dejará de funcionar.", confirmText: "Generar" })) return;
  try {
    const result = await props.api.resetAcademyPassword(person.id);
    const progs = [...new Set((person.workshops ?? []).map((w) => (w.program === "codeup" ? "codeup" : "ai-academy")))];
    created.value = { fullName: person.fullName, email: person.email, password: result.temporaryPassword, phone: person.phone, reset: true, programs: progs };
    creating.value = true;
    await load();
  } catch (value) {
    say(problem(value, "No se pudo restablecer."), "error");
  }
}

// ---------------------------------------------------------------- mensaje de bienvenida
const loginUrl = computed(() => {
  if (role.value !== "student") return `${window.location.origin}/blog-admin/`;
  const progs = created.value?.programs ?? [];
  if (progs.includes("codeup") && !progs.includes("ai-academy")) return `${window.location.origin}/codeup/acceso/`;
  if (progs.includes("codeup") && progs.includes("ai-academy")) {
    return `CodeUp: ${window.location.origin}/codeup/acceso/ · AI Academy: ${window.location.origin}/ai-academy/acceso/`;
  }
  return `${window.location.origin}/ai-academy/acceso/`;
});
const welcome = computed(() => {
  if (!created.value) return "";
  const first = created.value.fullName.split(" ")[0];
  const where = role.value === "student" ? "tu campus de Campuslands" : "el administrador de Campuslands";
  if (created.value.active) return `Hola ${first}, ya tienes acceso a ${where}.\n\nIngresa en: ${loginUrl.value}\nCorreo: ${created.value.email}\nContraseña: ${created.value.password}`;
  return `Hola ${first}, ya tienes acceso a ${where}.\n\nIngresa en: ${loginUrl.value}\nCorreo: ${created.value.email}\nContraseña temporal: ${created.value.password}\n\nAl entrar te pediremos crear tu propia contraseña.`;
});
const whatsappLink = computed(() => {
  const digits = (created.value?.phone || "").replace(/\D/g, "");
  const number = digits.length === 8 ? `502${digits}` : digits;
  return `https://wa.me/${number}?text=${encodeURIComponent(welcome.value)}`;
});
async function copyWelcome() {
  try { await navigator.clipboard.writeText(welcome.value); say("Mensaje copiado. Pégalo en WhatsApp o en un correo."); }
  catch { await showCopy({ title: "Copia el mensaje", value: welcome.value }); }
}

onMounted(load);
</script>

<template>
  <section class="ac users">
    <div class="users__bar">
      <nav class="seg" aria-label="Tipo de cuenta">
        <button type="button" :class="{ active: role === 'student' }" @click="role = 'student'">Estudiantes</button>
        <button type="button" :class="{ active: role === 'admin' }" @click="role = 'admin'">Administradores</button>
      </nav>
      <label class="field users__search"><input v-model="search" placeholder="Buscar por nombre o correo" aria-label="Buscar" /></label>
      <select v-if="role === 'student'" v-model="programFilter" class="users__filter" aria-label="Filtrar por programa">
        <option value="todos">Todos los programas</option>
        <option value="ai-academy">AI Academy (Talleres IA)</option>
        <option value="codeup">CodeUp (Módulos)</option>
        <option value="sin-asignar">Sin talleres ni módulos</option>
      </select>
      <select v-model="filter" class="users__filter" aria-label="Filtrar">
        <option value="todos">Todas</option>
        <option value="activos">Activas</option>
        <option value="pendientes">Deben cambiar contraseña</option>
        <option value="bloqueados">Bloqueadas</option>
      </select>
      <button type="button" class="primary-action" :disabled="role === 'admin' && !canManageAdmins" :title="role === 'admin' && !canManageAdmins ? 'Solo la cuenta principal crea administradores' : ''" @click="openCreate">
        + {{ role === "student" ? "Nuevo estudiante" : "Nuevo administrador" }}
      </button>
    </div>

    <p v-if="role === 'admin' && !canManageAdmins" class="users__note">Solo la cuenta principal puede crear o editar administradores.</p>

    <div v-if="loading" class="state"><i aria-hidden="true"></i><p>Cargando cuentas…</p></div>
    <div v-else-if="error" class="state"><p class="error">{{ error }}</p></div>
    <div v-else-if="!visible.length" class="empty" style="margin-top: 18px">
      <b><AcademyIcon :name="role === 'student' ? 'diploma' : 'escudo'" :size="26" /></b>
      <strong>{{ users.length ? "Nada coincide con la búsqueda" : role === "student" ? "Aún no hay estudiantes" : "Aún no hay administradores" }}</strong>
      {{ users.length ? "Prueba con otro nombre o filtro." : "Crea la primera cuenta con el botón de arriba." }}
    </div>
    <div v-else class="cards">
      <article v-for="person in visible" :key="person.id" class="person" :class="{ 'is-blocked': person.blocked }">
        <header>
          <span
            class="avatar"
            :class="{ 'avatar--photo': person.graduations?.[0]?.photoUrl }"
            :style="{ '--accent': person.workshops?.[0] ? accentOf(person.workshops[0].key) : '#57BBFF' }"
          >
            <img v-if="person.graduations?.[0]?.photoUrl" :src="photoFullUrl(person.graduations[0].photoUrl)" :alt="person.fullName" />
            <template v-else>{{ initials(person.fullName) }}</template>
          </span>
          <div>
            <strong>{{ person.fullName }}</strong>
            <span>{{ person.email }}</span>
          </div>
        </header>
        <div class="person__chips">
          <span v-if="person.isOwner" class="chip chip--ok">Cuenta principal</span>
          <span v-if="person.blocked" class="chip chip--bad">Bloqueada</span>
          <span v-else-if="person.mustChangePassword" class="chip chip--warn">Debe cambiar contraseña</span>
          <span v-else class="chip chip--ok">Activa</span>
          <span
            v-for="item in person.workshops ?? []"
            :key="item.key"
            class="chip"
            :style="{ '--accent': item.accent || (item.program === 'codeup' ? '#2CAAFF' : '#7A3CFF') }"
            :title="`${item.program === 'codeup' ? 'CodeUp' : 'AI Academy'} · ${item.title}${item.block ? ` · ${item.block.name}` : ''}`"
          >
            {{ item.code }}<small v-if="item.block" class="chip__block">{{ item.block.name }}</small>
          </span>
          <span
            v-for="grad in person.graduations ?? []"
            :key="`grad-${grad.entryId}`"
            class="chip"
            :class="grad.isComplete ? 'chip--grad-ok' : 'chip--warn'"
            :title="`${grad.title} · ${grad.isComplete ? 'Foto y texto cargados en pizarra' : 'Pendiente de subir foto o texto'}`"
          >
            {{ grad.code }} · {{ grad.isComplete ? "En pizarra" : "Graduación pendiente" }}
          </span>
          <span v-if="role === 'student' && !(person.workshops ?? []).length && !(person.graduations ?? []).length" class="chip chip--soft">Sin talleres</span>
        </div>

        <div v-if="person.graduations?.[0]?.message" class="person__grad-preview">
          <small>{{ person.graduations[0].tagline || "Recuerdo de graduación" }}</small>
          <p>“{{ person.graduations[0].message }}”</p>
        </div>

        <footer>
          <button type="button" class="ghost-action ghost-action--small" :disabled="role === 'admin' && !canManageAdmins" @click="openEdit(person)">
            {{ role === "student" ? "Editar usuario y graduación" : "Editar" }}
          </button>
          <button type="button" class="ghost-action ghost-action--small" :disabled="role === 'admin' && !canManageAdmins" @click="resetPassword(person)">Restablecer contraseña</button>
          <button v-if="!person.isOwner" type="button" class="ghost-action ghost-action--small" :class="{ 'ghost-action--danger': !person.blocked }" :disabled="role === 'admin' && !canManageAdmins" @click="toggleBlock(person)">{{ person.blocked ? "Desbloquear" : "Bloquear" }}</button>
        </footer>
      </article>
    </div>

    <!-- Crear / credenciales -->
    <transition name="modal">
      <div v-if="creating" class="modal" role="dialog" aria-modal="true" aria-labelledby="nueva-cuenta" @click.self="creating = false">
        <div class="modal__card modal__card--wide">
          <template v-if="created">
            <h3 id="nueva-cuenta">{{ created.reset ? "Contraseña restablecida" : role === "student" ? "Estudiante listo" : "Administrador listo" }}</h3>
            <p v-if="created.active">La cuenta ya está activa con la contraseña que definiste: puede entrar de una vez. Comparte estos datos ahora, no se vuelven a mostrar.</p>
            <p v-else>Comparte estos datos ahora: la contraseña temporal no se vuelve a mostrar. Al entrar, se le pedirá crear la suya.</p>
            <div class="secret">
              <dl>
                <dt>Nombre</dt><dd>{{ created.fullName }}</dd>
                <dt>Correo</dt><dd>{{ created.email }}</dd>
                <dt>Contraseña</dt><dd>{{ created.password }}</dd>
                <dt>Acceso</dt><dd>{{ loginUrl }}</dd>
              </dl>
            </div>
            <div class="form-actions">
              <button type="button" class="ghost-action" @click="copyWelcome">Copiar mensaje de bienvenida</button>
              <a v-if="created.phone" class="ghost-action" :href="whatsappLink" target="_blank" rel="noopener">Enviar por WhatsApp</a>
              <button type="button" class="primary-action" @click="creating = false; created = null">Listo</button>
            </div>
          </template>

          <form v-else @submit.prevent="create">
            <h3 id="nueva-cuenta">{{ role === "student" ? "Nuevo estudiante" : "Nuevo administrador" }}</h3>
            <p>{{ role === "student" ? "Configura sus datos, talleres y su apartado de graduación." : "Podrá gestionar el blog y el campus de Campuslands." }}</p>
            <div class="grid-2">
              <label class="field">Nombre completo<input v-model="form.fullName" maxlength="120" required placeholder="Como aparecerá en el diploma y pizarra" /></label>
              <label class="field">Correo<input v-model="form.email" type="email" maxlength="160" required /></label>
            </div>
            <label class="field" style="margin-top: 12px">WhatsApp (opcional)<input v-model="form.phone" maxlength="30" placeholder="Ej. 5555 1234" /><small>Para enviarle el acceso con un clic.</small></label>
            <div class="field" style="margin-top: 12px">Contraseña (opcional)
              <div class="pass">
                <input v-model="form.password" :type="showPassword ? 'text' : 'password'" maxlength="72" autocomplete="new-password" placeholder="Déjala vacía para generar una temporal" aria-label="Contraseña" />
                <button type="button" class="ghost-action ghost-action--small" @click="showPassword = !showPassword">{{ showPassword ? "Ocultar" : "Ver" }}</button>
                <button type="button" class="ghost-action ghost-action--small" @click="form.password = generatePassword(); showPassword = true">Generar</button>
              </div>
              <small>{{ form.password ? "La cuenta queda activa de una vez con esta contraseña." : "Sin contraseña, se genera una temporal y debe cambiarla al primer ingreso." }} Mínimo 8 caracteres, con letras y números.</small>
            </div>
            <template v-if="role === 'student'">
              <div class="field" style="margin-top: 14px">Asociar a AI Academy y CodeUp
                <div class="wpick-groups">
                  <div v-if="aiWorkshops.length" class="wpick-group">
                    <div class="wpick-group__head">
                      <span><strong>AI Academy</strong> · Talleres de IA ({{ aiWorkshops.filter((w) => form.workshops.includes(w.key)).length }}/{{ aiWorkshops.length }})</span>
                      <button type="button" class="link-action" @click="toggleGroup(form.workshops, aiWorkshops, form.blocks)">
                        {{ aiWorkshops.every((w) => form.workshops.includes(w.key)) ? "Quitar todos" : "Seleccionar todos" }}
                      </button>
                    </div>
                    <div class="wpick">
                      <label v-for="workshop in aiWorkshops" :key="workshop.key" class="wpick__item" :class="{ active: form.workshops.includes(workshop.key) }" :style="{ '--accent': workshop.accent || '#7A3CFF' }">
                        <input v-model="form.workshops" type="checkbox" :value="workshop.key" />
                        <span class="chip">{{ workshop.code }}</span>
                        <span>{{ workshop.title }}</span>
                        <select v-if="form.workshops.includes(workshop.key)" v-model.number="form.blocks[workshop.key]" class="wpick__block" aria-label="Bloque" @click.stop>
                          <option :value="undefined">{{ workshop.blocks?.[0]?.name ?? "Bloque 1" }}</option>
                          <option v-for="block in (workshop.blocks ?? []).slice(1)" :key="block.id" :value="block.id">{{ block.name }}</option>
                        </select>
                      </label>
                    </div>
                  </div>

                  <div v-if="codeupWorkshops.length" class="wpick-group wpick-group--codeup">
                    <div class="wpick-group__head">
                      <span><strong>CodeUp</strong> · Módulos de desarrollo ({{ codeupWorkshops.filter((w) => form.workshops.includes(w.key)).length }}/{{ codeupWorkshops.length }})</span>
                      <button type="button" class="link-action" @click="toggleGroup(form.workshops, codeupWorkshops, form.blocks)">
                        {{ codeupWorkshops.every((w) => form.workshops.includes(w.key)) ? "Quitar todos" : "Seleccionar todos" }}
                      </button>
                    </div>
                    <div class="wpick">
                      <label v-for="workshop in codeupWorkshops" :key="workshop.key" class="wpick__item" :class="{ active: form.workshops.includes(workshop.key) }" :style="{ '--accent': workshop.accent || '#2CAAFF' }">
                        <input v-model="form.workshops" type="checkbox" :value="workshop.key" />
                        <span class="chip">{{ workshop.code }}</span>
                        <span>{{ workshop.title }}</span>
                        <select v-if="form.workshops.includes(workshop.key)" v-model.number="form.blocks[workshop.key]" class="wpick__block" aria-label="Cohorte o bloque" @click.stop>
                          <option :value="undefined">{{ workshop.blocks?.[0]?.name ?? "Bloque 1" }}</option>
                          <option v-for="block in (workshop.blocks ?? []).slice(1)" :key="block.id" :value="block.id">{{ block.name }}</option>
                        </select>
                      </label>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Apartado de Graduación del Camper al crear -->
              <div class="user-grad-box">
                <div class="user-grad-box__head">
                  <div>
                    <strong>Apartado de Graduación del Camper</strong>
                    <small>Amarra al estudiante a su bloque de graduación y sube su única foto y texto para la pizarra.</small>
                  </div>
                </div>
                <label class="field">Bloque de graduación asignado
                  <select v-model.number="gradForm.graduationId">
                    <option :value="0">Sin asignar a graduación todavía</option>
                    <option v-for="grad in graduations" :key="grad.id" :value="grad.id">
                      {{ grad.code }} · {{ grad.title }}
                    </option>
                  </select>
                </label>

                <div v-if="gradForm.graduationId" class="user-grad-box__body">
                  <div class="user-grad-box__polaroid">
                    <div class="user-grad-box__thumb">
                      <img v-if="gradForm.photoUrl" :src="gradForm.photoUrl" alt="Vista previa" />
                      <span v-else>Sin fotografía</span>
                    </div>
                    <label class="ghost-action ghost-action--small user-grad-box__upload">
                      <input type="file" accept="image/jpeg,image/png,image/webp" :disabled="uploadingPhoto" @change="onUploadCamperGradPhoto" />
                      {{ uploadingPhoto ? "Subiendo…" : gradForm.photoUrl ? "Cambiar foto" : "Subir 1 foto" }}
                    </label>
                  </div>
                  <div class="user-grad-box__fields">
                    <div class="grid-2">
                      <label class="field">Frase corta en tiza (máx. 48)<input v-model="gradForm.tagline" maxlength="48" placeholder="Ej. First Deploy Live!" /></label>
                      <label class="field">Especialidad o rol (máx. 70)<input v-model="gradForm.roleTitle" maxlength="70" placeholder="Ej. Fullstack Developer · CodeUp" /></label>
                    </div>
                    <label class="field">Mensaje de graduación en la pizarra (máx. 260)
                      <textarea v-model="gradForm.message" rows="2" maxlength="260" placeholder="Dedicatoria o logro del camper que se dibujará en la pizarra…"></textarea>
                    </label>
                    <div class="grid-2">
                      <label class="field">Marco en tiza
                        <select v-model="gradForm.frameStyle">
                          <option v-for="st in FRAME_STYLES" :key="st.value" :value="st.value">{{ st.label }}</option>
                        </select>
                      </label>
                      <label class="field">Dibujo en tiza
                        <select v-model="gradForm.doodle">
                          <option v-for="d in DOODLES" :key="d.value" :value="d.value">{{ d.label }}</option>
                        </select>
                      </label>
                    </div>
                  </div>
                </div>
              </div>
            </template>
            <p v-if="formError" class="error" style="margin-top: 12px">{{ formError }}</p>
            <div class="form-actions">
              <button type="button" class="ghost-action" @click="creating = false">Cancelar</button>
              <button type="submit" class="primary-action" :disabled="busy">{{ busy ? "Creando…" : "Crear cuenta" }}</button>
            </div>
          </form>
        </div>
      </div>
    </transition>

    <!-- Editar usuario + su apartado de graduación -->
    <transition name="modal">
      <div v-if="editing" class="modal" role="dialog" aria-modal="true" aria-labelledby="editar-cuenta" @click.self="editing = null">
        <form class="modal__card modal__card--wide" @submit.prevent="saveEdit">
          <h3 id="editar-cuenta">Ficha del estudiante y graduación</h3>
          <p>{{ editing.email }}</p>
          <div class="grid-2">
            <label class="field">Nombre completo<input v-model="editForm.fullName" maxlength="120" required /></label>
            <label class="field">WhatsApp<input v-model="editForm.phone" maxlength="30" /></label>
          </div>
          <div class="field" style="margin-top: 12px">Nueva contraseña (opcional)
            <div class="pass">
              <input v-model="editForm.password" :type="showPassword ? 'text' : 'password'" maxlength="72" autocomplete="new-password" placeholder="Déjala vacía para no cambiarla" aria-label="Nueva contraseña" />
              <button type="button" class="ghost-action ghost-action--small" @click="showPassword = !showPassword">{{ showPassword ? "Ocultar" : "Ver" }}</button>
              <button type="button" class="ghost-action ghost-action--small" @click="editForm.password = generatePassword(); showPassword = true">Generar</button>
            </div>
            <small>Si la escribes, reemplaza la actual y la cuenta queda activa sin pedir cambio.</small>
          </div>
          <div v-if="editing.role === 'student'" class="field" style="margin-top: 14px">Talleres de AI Academy y módulos de CodeUp
            <div class="wpick-groups">
              <div v-if="aiWorkshops.length" class="wpick-group">
                <div class="wpick-group__head">
                  <span><strong>AI Academy</strong> · Talleres de IA ({{ aiWorkshops.filter((w) => editForm.workshops.includes(w.key)).length }}/{{ aiWorkshops.length }})</span>
                  <button type="button" class="link-action" @click="toggleGroup(editForm.workshops, aiWorkshops, editForm.blocks)">
                    {{ aiWorkshops.every((w) => editForm.workshops.includes(w.key)) ? "Quitar todos" : "Seleccionar todos" }}
                  </button>
                </div>
                <div class="wpick">
                  <label v-for="workshop in aiWorkshops" :key="workshop.key" class="wpick__item" :class="{ active: editForm.workshops.includes(workshop.key) }" :style="{ '--accent': workshop.accent || '#7A3CFF' }">
                    <input v-model="editForm.workshops" type="checkbox" :value="workshop.key" />
                    <span class="chip">{{ workshop.code }}</span>
                    <span>{{ workshop.title }}</span>
                    <select v-if="editForm.workshops.includes(workshop.key) && workshop.blocks?.length" v-model.number="editForm.blocks[workshop.key]" class="wpick__block" aria-label="Bloque" @click.stop>
                      <option v-for="block in workshop.blocks" :key="block.id" :value="block.id">{{ block.name }}</option>
                    </select>
                  </label>
                </div>
              </div>

              <div v-if="codeupWorkshops.length" class="wpick-group wpick-group--codeup">
                <div class="wpick-group__head">
                  <span><strong>CodeUp</strong> · Módulos de desarrollo ({{ codeupWorkshops.filter((w) => editForm.workshops.includes(w.key)).length }}/{{ codeupWorkshops.length }})</span>
                  <button type="button" class="link-action" @click="toggleGroup(editForm.workshops, codeupWorkshops, editForm.blocks)">
                    {{ codeupWorkshops.every((w) => editForm.workshops.includes(w.key)) ? "Quitar todos" : "Seleccionar todos" }}
                  </button>
                </div>
                <div class="wpick">
                  <label v-for="workshop in codeupWorkshops" :key="workshop.key" class="wpick__item" :class="{ active: editForm.workshops.includes(workshop.key) }" :style="{ '--accent': workshop.accent || '#2CAAFF' }">
                    <input v-model="editForm.workshops" type="checkbox" :value="workshop.key" />
                    <span class="chip">{{ workshop.code }}</span>
                    <span>{{ workshop.title }}</span>
                    <select v-if="editForm.workshops.includes(workshop.key) && workshop.blocks?.length" v-model.number="editForm.blocks[workshop.key]" class="wpick__block" aria-label="Cohorte o bloque" @click.stop>
                      <option v-for="block in workshop.blocks" :key="block.id" :value="block.id">{{ block.name }}</option>
                    </select>
                  </label>
                </div>
              </div>
            </div>
          </div>

          <!-- APARTADO DE GRADUACIÓN DENTRO DEL USUARIO DEL CAMPER -->
          <div v-if="editing.role === 'student'" class="user-grad-box">
            <div class="user-grad-box__head">
              <div>
                <strong>Apartado de Graduación del Camper (1 fotografía y 1 texto)</strong>
                <small>La fotografía y dedicatoria cargadas aquí pertenecen al usuario de {{ editForm.fullName || editing.fullName }} y se dibujan en vivo en la pizarra.</small>
              </div>
              <a
                v-if="selectedGradSlug"
                class="ghost-action ghost-action--small"
                :href="`/graduaciones/${selectedGradSlug}/${gradForm.entryId ? `?camper=${gradForm.entryId}` : ''}`"
                target="_blank"
                rel="noopener"
              >
                Ver en la pizarra ↗
              </a>
            </div>

            <label class="field">Bloque de graduación del camper
              <select v-model.number="gradForm.graduationId" @change="onSelectGraduationForUser">
                <option :value="0">Sin asignar a bloque de graduación</option>
                <option v-for="grad in graduations" :key="grad.id" :value="grad.id">
                  {{ grad.code }} · {{ grad.title }} ({{ grad.cohortLabel || grad.ceremonyDate }})
                </option>
              </select>
            </label>

            <div v-if="gradForm.graduationId" class="user-grad-box__body">
              <div class="user-grad-box__polaroid">
                <div class="user-grad-box__thumb">
                  <img v-if="gradForm.photoUrl" :src="gradForm.photoUrl" :alt="editForm.fullName" />
                  <span v-else>Sin foto cargada</span>
                </div>
                <span class="user-grad-box__polaroid-cap">{{ gradForm.tagline || "Camper Graduado" }}</span>
                <label class="ghost-action ghost-action--small user-grad-box__upload">
                  <input type="file" accept="image/jpeg,image/png,image/webp" :disabled="uploadingPhoto" @change="onUploadCamperGradPhoto" />
                  {{ uploadingPhoto ? "Subiendo…" : gradForm.photoUrl ? "Reemplazar fotografía" : "Subir fotografía" }}
                </label>
              </div>

              <div class="user-grad-box__fields">
                <div class="grid-2">
                  <label class="field">Frase corta en tiza bajo la foto (máx. 48)
                    <input v-model="gradForm.tagline" maxlength="48" placeholder="Ej. First Deploy Live!" />
                  </label>
                  <label class="field">Rol o especialidad del camper (máx. 70)
                    <input v-model="gradForm.roleTitle" maxlength="70" placeholder="Ej. Fullstack Developer · React & Node.js" />
                  </label>
                </div>
                <label class="field">Texto único de graduación del camper (máx. 260 caracteres)
                  <textarea
                    v-model="gradForm.message"
                    rows="3"
                    maxlength="260"
                    placeholder="Escribe el mensaje del camper que se animará en tiza junto a su fotografía…"
                  ></textarea>
                </label>
                <div class="grid-2">
                  <label class="field">Marco dibujado en tiza
                    <select v-model="gradForm.frameStyle">
                      <option v-for="st in FRAME_STYLES" :key="st.value" :value="st.value">{{ st.label }}</option>
                    </select>
                  </label>
                  <label class="field">Ilustración en tiza
                    <select v-model="gradForm.doodle">
                      <option v-for="d in DOODLES" :key="d.value" :value="d.value">{{ d.label }}</option>
                    </select>
                  </label>
                </div>
              </div>
            </div>
          </div>

          <p v-if="editError" class="error" style="margin-top: 12px">{{ editError }}</p>
          <div class="form-actions">
            <button type="button" class="ghost-action" @click="editing = null">Cancelar</button>
            <button type="submit" class="primary-action" :disabled="busy">Guardar usuario y graduación</button>
          </div>
        </form>
      </div>
    </transition>
  </section>
</template>

<style scoped src="./academy-admin.css"></style>
<style scoped>
.users { margin-top: 28px; padding-bottom: 60px; }
.users__bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.users__search { flex: 1; min-width: 200px; }
.users__filter { min-height: 44px; padding: 0 12px; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 12px; color: #fff; background: var(--field); font: inherit; font-size: 13px; }
.users__note { margin: 12px 0 0; color: #ffd591; font-size: 12px; }
.pass { display: flex; gap: 8px; }
.pass input { flex: 1; min-width: 0; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); gap: 12px; margin-top: 18px; }
.person { display: flex; flex-direction: column; gap: 12px; padding: 18px; border: 1px solid var(--line); border-radius: 20px; background: var(--card); transition: border-color 0.2s, transform 0.2s; }
.person:hover { border-color: rgba(87, 187, 255, 0.35); transform: translateY(-2px); }
.person.is-blocked { opacity: 0.6; }
.person header { display: flex; align-items: center; gap: 12px; min-width: 0; }
.person header div { display: grid; gap: 3px; min-width: 0; }
.person strong { overflow: hidden; font-size: 15px; text-overflow: ellipsis; white-space: nowrap; }
.person header span:not(.avatar) { overflow: hidden; color: var(--muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.avatar--photo { overflow: hidden; padding: 0; border: 1.5px solid #faf6ee; }
.avatar--photo img { width: 100%; height: 100%; object-fit: cover; display: block; }
.person__chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.chip--grad-ok { border-color: rgba(243, 229, 171, 0.45); color: #f3e5ab; background: rgba(243, 229, 171, 0.12); }
.person__grad-preview { padding: 10px 12px; border: 1px solid rgba(243, 229, 171, 0.18); border-radius: 12px; background: rgba(15, 20, 18, 0.65); }
.person__grad-preview small { display: block; color: #f3e5ab; font-size: 11px; font-weight: 700; margin-bottom: 3px; }
.person__grad-preview p { margin: 0; color: rgba(248, 250, 252, 0.86); font-size: 12px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.person footer { display: flex; flex-wrap: wrap; gap: 6px; margin-top: auto; padding-top: 12px; border-top: 1px solid rgba(255, 255, 255, 0.06); }
.wpick-groups { display: grid; gap: 12px; }
.wpick-group { display: grid; gap: 8px; padding: 12px; border: 1px solid rgba(122, 60, 255, 0.25); border-radius: 14px; background: rgba(122, 60, 255, 0.05); }
.wpick-group--codeup { border-color: rgba(44, 170, 255, 0.28); background: rgba(44, 170, 255, 0.05); }
.wpick-group__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--muted); }
.wpick-group__head strong { color: #fff; font-size: 13px; }
.wpick { display: grid; gap: 6px; }
.wpick__item { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; color: #fff; font-size: 13px; font-weight: 600; cursor: pointer; transition: border-color 0.2s, background 0.2s; }
.wpick__item.active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.wpick__item input { accent-color: var(--green); }
.wpick__block { margin-left: auto; min-height: 32px; max-width: 200px; padding: 0 8px; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 9px; color: #fff; background: var(--field); font: inherit; font-size: 12px; }
.wpick__hint { display: block; margin-top: 8px; color: var(--muted); font-size: 11px; }
.chip__block { margin-left: 6px; padding-left: 6px; border-left: 1px solid rgba(3, 11, 40, 0.3); font: 700 9px/1 ui-monospace, monospace; text-transform: none; }

.modal__card--wide { width: min(100%, 720px); max-height: 90vh; overflow-y: auto; }
.user-grad-box { display: grid; gap: 12px; margin-top: 16px; padding: 14px 16px; border: 1px solid rgba(243, 229, 171, 0.28); border-radius: 16px; background: rgba(14, 19, 18, 0.78); }
.user-grad-box__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.user-grad-box__head strong { display: block; color: #f3e5ab; font-size: 14px; }
.user-grad-box__head small { display: block; color: var(--muted); font-size: 12px; margin-top: 2px; }
.user-grad-box__body { display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 16px; align-items: start; margin-top: 4px; }
@media (max-width: 620px) {
  .user-grad-box__body { grid-template-columns: 1fr; }
}
.user-grad-box__polaroid { display: grid; gap: 8px; padding: 8px 8px 12px; border-radius: 4px; background: #faf6ee; color: #1e2328; box-shadow: 0 10px 24px rgba(0, 0, 0, 0.55); text-align: center; }
.user-grad-box__thumb { aspect-ratio: 1; overflow: hidden; border-radius: 2px; background: #141917; display: grid; place-items: center; color: rgba(255, 255, 255, 0.5); font-size: 11px; }
.user-grad-box__thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.user-grad-box__polaroid-cap { font-size: 11px; font-weight: 700; color: #23272a; }
.user-grad-box__upload { position: relative; justify-content: center; width: 100%; border-color: rgba(30, 35, 40, 0.25); color: #141917; background: rgba(20, 25, 23, 0.08); cursor: pointer; }
.user-grad-box__upload input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.user-grad-box__fields { display: grid; gap: 10px; }
.user-grad-box__fields textarea,
.user-grad-box__fields select { width: 100%; padding: 9px 11px; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 10px; color: #fff; background: var(--field); font: inherit; font-size: 13px; }
</style>
