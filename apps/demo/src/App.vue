<script setup lang="ts">
import SessionGate from '../../shared/SessionGate.vue';
import Dashboard from './Dashboard.vue';
</script>
<template><SessionGate v-slot="{ role }"><Dashboard :role="role" /></SessionGate></template>
