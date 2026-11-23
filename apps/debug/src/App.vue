<script setup lang="ts">
import SessionGate from '../../shared/SessionGate.vue';
import DebugConsole from './DebugConsole.vue';
</script>
<template>
  <SessionGate title="登录 API 联调台" v-slot="{ role }">
    <DebugConsole :role="role" />
  </SessionGate>
</template>
