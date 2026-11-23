<script setup lang="ts">
import { computed } from 'vue';
import SessionGate from '../../shared/SessionGate.vue';
import TopNav, { type NavKey } from '../../shared/TopNav.vue';
import CaseList from './CaseList.vue';
import CaseEditor from './CaseEditor.vue';
import AssetLibrary from './AssetLibrary.vue';
import AgentAdmin from './AgentAdmin.vue';
import { useHashRoute } from './route';

const route = useHashRoute();
const active = computed<NavKey>(() => route.value.name === 'case' ? 'cases' : route.value.name);
</script>

<template>
  <SessionGate editor title="登录 Twin Studio" v-slot="{ role, username, logout }">
    <TopNav v-if="route.name !== 'case'" site="editor" :active="active" :username="username" @logout="logout" />
    <CaseList v-if="route.name === 'cases'" :role="role" />
    <CaseEditor v-else-if="route.name === 'case'" :key="route.sceneId" :scene-id="route.sceneId" :role="role" />
    <AssetLibrary v-else-if="route.name === 'assets'" :role="role" :tab="route.tab" />
    <AgentAdmin v-else-if="route.name === 'agent'" :role="role" />
  </SessionGate>
</template>
