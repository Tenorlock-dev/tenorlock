<script setup lang="ts">
import { ref } from 'vue'
import Simulator from './Simulator.vue'
import Holder from './Holder.vue'
import Premium from './Premium.vue'
import type { LabInput } from './example.ts'
import { DRAFT, INTRO, FOOTER } from './copy.ts'

const input = ref<LabInput | null>(null)
const unlocked = ref(false)
</script>

<template>
  <a class="skip" href="#main">Skip to the lab</a>
  <header class="site-header">
    <div class="w">
      <span class="brand">TENORLOCK</span>
      <span class="status"><i aria-hidden="true"></i>Lab draft</span>
    </div>
  </header>
  <main id="main" tabindex="-1">
    <section class="hero">
      <div class="w">
        <p class="eyebrow">{{ DRAFT }}</p>
        <h1>{{ INTRO.title }}</h1>
        <p class="lede link-line">{{ INTRO.link }}</p>
        <p>{{ INTRO.labLine }}</p>
        <p>{{ INTRO.lede }}</p>
        <p>{{ INTRO.free }}</p>
      </div>
    </section>
    <Simulator @update="input = $event" />
    <Holder @unlocked="unlocked = $event" />
    <Premium v-if="unlocked" :input="input" />
  </main>
  <footer class="site-footer"><div class="w"><p>{{ FOOTER }}</p></div></footer>
</template>
