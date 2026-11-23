<script setup lang="ts">
import { computed } from 'vue';
import Icon from './Icon.vue';
import { siteUrl, type Site } from './ui';

export type NavKey = 'cases' | 'assets' | 'debug' | 'agent' | 'dashboard';
const props = defineProps<{ active: NavKey; username?: string; site: Site }>();
const emit = defineEmits<{ logout: [] }>();
const editorLink = (hash: string) => props.site === 'editor' ? hash : siteUrl('editor', `/${hash}`);
const items = computed(() => [
  { key: 'cases', label: '案例', long: '案例中心', icon: 'cases', href: editorLink('#/cases'), external: false },
  { key: 'assets', label: '资产', long: '资产库', icon: 'assets', href: editorLink('#/assets'), external: false },
  { key: 'debug', label: 'API 联调', long: 'API 联调', icon: 'code', href: props.site === 'debug' ? '#' : siteUrl('debug', '/'), external: false },
  { key: 'agent', label: 'Agent', long: 'Agent 管理', icon: 'bot', href: editorLink('#/agent'), external: false },
  { key: 'dashboard', label: '大屏', long: '业务大屏', icon: 'monitor', href: siteUrl('demo', '/'), external: true },
] as const);
</script>

<template>
  <header class="top-nav" data-testid="top-nav">
    <a class="brand-link" :href="editorLink('#/cases')" aria-label="Twin Studio 首页">
      <span class="logo-mark"><Icon name="logo" :size="18" :stroke="2" /></span>
      <span class="brand-text"><strong>Twin Studio</strong><span>数字孪生 PaaS</span></span>
    </a>
    <nav class="nav-links" aria-label="主导航">
      <a v-for="item in items" :key="item.key" :href="item.href" :class="{ active: active === item.key }" :aria-current="active === item.key ? 'page' : undefined"
        :target="item.external ? '_blank' : undefined" :rel="item.external ? 'noopener' : undefined" :data-testid="`nav-${item.key}`">
        <Icon :name="item.icon" :size="15" />
        <span class="label">{{ item.long }}</span>
        <Icon v-if="item.external" name="external" :size="12" class="ext" />
      </a>
    </nav>
    <div class="nav-right">
      <slot />
      <div v-if="username" class="user-chip" :title="`已登录：${username}`">
        <span class="avatar">{{ username.slice(0, 1) }}</span>
        <span class="name">{{ username }}</span>
        <button class="ghost icon sm" title="退出登录" aria-label="退出登录" data-testid="logout" @click="emit('logout')"><Icon name="logout" :size="15" /></button>
      </div>
    </div>
  </header>
</template>
