<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { TwinError, type Role } from '@twin/sdk';
import Icon from './Icon.vue';
import { client, message } from './ui';

const props = defineProps<{ editor?: boolean; title?: string }>();
const role = ref<Role | null>(null);
const username = ref('');
const form = ref({ username: '', password: '' });
const reveal = ref(false);
const error = ref('');
const busy = ref(true);
async function check() {
  busy.value = true;
  try {
    const session = await client.session();
    role.value = session.role; username.value = session.username || '';
  } catch (cause) {
    if (cause instanceof TwinError && cause.code === 'E_AUTH_REQUIRED') role.value = null;
    else error.value = message(cause);
  } finally { busy.value = false; }
}
async function login() {
  error.value = '';
  busy.value = true;
  try {
    const session = await client.login(form.value.username.trim(), form.value.password);
    role.value = session.role; username.value = session.username || form.value.username.trim();
    form.value.password = '';
  } catch (cause) {
    error.value = cause instanceof TwinError && cause.code === 'E_AUTH_REQUIRED' ? '用户名或密码错误' : message(cause);
  } finally { busy.value = false; }
}
async function logout() {
  try { await client.logout(); } catch { /* session may already be gone */ }
  role.value = null; username.value = '';
}
onMounted(check);
const steps = [
  ['01', '案例列表', '集中管理全部场景'],
  ['02', '创建 / 编辑', '空白、资产或 DSL 场景包'],
  ['03', '保存', '草稿乐观锁持久化'],
  ['04', '发布', '不可变版本 · 交付码'],
  ['05', 'API 联调', 'SDK 与 DSL 命令验证'],
];
</script>

<template>
  <slot v-if="role && (!props.editor || role !== 'viewer')" :role="role" :username="username" :logout="logout" />
  <main v-else class="login-stage">
    <section class="login-hero" aria-hidden="true">
      <div class="row" style="gap:10px">
        <span class="logo-mark"><Icon name="logo" :size="18" :stroke="2" /></span>
        <strong style="color:var(--c-fg);font-size:var(--fs-lg)">Twin Studio</strong>
      </div>
      <div>
        <span class="pill pink"><Icon name="sparkles" :size="12" />WebGL 数字孪生 PaaS</span>
        <h1>把<span class="gradient-text">三维场景</span>变成<br />可交付、可联调的产品</h1>
        <p class="lead">案例、资产、DSL 场景契约与 SDK 在同一个工作台闭环：导入即校验，发布即交付，联调即验收。</p>
        <div class="flow-steps">
          <div v-for="[index, title, text] in steps" :key="index" class="flow-step"><i>{{ index }}</i><b>{{ title }}</b><span>{{ text }}</span></div>
        </div>
      </div>
      <p class="small faint">Three.js · WebGL2 · 自有 SDK · 无像素流依赖</p>
    </section>
    <section class="login-panel">
      <div class="login-card">
        <span class="eyebrow">Sign in</span>
        <h2>{{ props.title || '登录平台' }}</h2>
        <p>使用平台账号登录，会话在编辑器、API 联调与业务大屏间共享。</p>
        <div v-if="role === 'viewer'" class="warning-box" style="margin-bottom:16px">当前账号为只读角色，无法进入编辑器。</div>
        <form class="login-form" @submit.prevent="login">
          <label for="login-username">用户名
            <span class="input-icon"><Icon name="user" /><input id="login-username" v-model="form.username" autocomplete="username" placeholder="请输入用户名" :disabled="busy" /></span>
          </label>
          <label for="login-password">密码
            <span class="input-icon"><Icon name="lock" />
              <input id="login-password" v-model="form.password" :type="reveal ? 'text' : 'password'" autocomplete="current-password" placeholder="请输入密码" :disabled="busy" />
              <button type="button" class="reveal" :aria-label="reveal ? '隐藏密码' : '显示密码'" @click="reveal = !reveal"><Icon :name="reveal ? 'eyeOff' : 'eye'" /></button>
            </span>
          </label>
          <div v-if="error" role="alert" class="error"><Icon name="alert" />{{ error }}</div>
          <button class="primary" :disabled="busy || !form.username.trim() || !form.password">
            <span v-if="busy" class="loader" style="border-top-color:#fff"></span>{{ busy ? '登录中…' : '登录' }}
          </button>
        </form>
        <div class="login-meta"><span>会话 8 小时有效 · HttpOnly Cookie</span><span>v0.1</span></div>
      </div>
    </section>
  </main>
</template>
