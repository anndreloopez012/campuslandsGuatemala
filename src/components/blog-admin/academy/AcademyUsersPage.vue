<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { AcademyWorkshop, BlogAdminApi } from "../../../lib/blog-admin";
import AcademyUsers from "./AcademyUsers.vue";

// Página propia de cuentas: administradores del panel y estudiantes de AI Academy y CodeUp.
const props = defineProps<{ api: BlogAdminApi }>();
const emit = defineEmits<{ (e: "notice", message: string, type?: "success" | "error"): void }>();

const workshops = ref<AcademyWorkshop[]>([]);
const totals = ref({ students: 0, admins: 0 });
const aiCount = computed(() => workshops.value.filter((w) => (w.program || "ai-academy") !== "codeup").length);
const codeupCount = computed(() => workshops.value.filter((w) => w.program === "codeup").length);

async function load() {
  try {
    const overview = await props.api.academyOverview("all");
    workshops.value = overview.workshops;
    totals.value = { students: overview.students, admins: overview.admins };
  } catch {
    workshops.value = [];
  }
}

onMounted(load);
</script>

<template>
  <section class="ac users-page">
    <header class="page-heading">
      <div>
        <p>PULSO / USUARIOS</p>
        <h1>Usuarios y accesos</h1>
        <span>Crea cuentas de administración para el panel y de estudiantes para los campus de AI Academy y CodeUp. Cada cuenta nueva recibe una contraseña temporal que debe cambiar al primer ingreso.</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="ghost-action" href="/codeup/acceso/" target="_blank" rel="noopener">Acceso CodeUp ↗</a>
        <a class="ghost-action" href="/ai-academy/acceso/" target="_blank" rel="noopener">Acceso AI Academy ↗</a>
      </div>
    </header>
    <dl class="stats">
      <div class="is-green"><dt>{{ totals.students }}</dt><dd>estudiantes</dd></div>
      <div class="is-violet"><dt>{{ totals.admins }}</dt><dd>administradores</dd></div>
      <div class="is-blue"><dt>{{ workshops.length }}</dt><dd>{{ aiCount }} AI Academy · {{ codeupCount }} CodeUp</dd></div>
    </dl>
    <AcademyUsers :api="api" :workshops="workshops" @notice="(message, type) => emit('notice', message, type)" @changed="load" />
  </section>
</template>

<style scoped src="./academy-admin.css"></style>
<style scoped>
.users-page { padding-bottom: 80px; }
</style>
