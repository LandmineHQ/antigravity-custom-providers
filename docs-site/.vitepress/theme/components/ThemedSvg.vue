<template>
  <figure class="themed-svg-figure">
    <img
      class="themed-svg-img themed-svg-light"
      :src="withBase(`/assets/svg/${name}-light.svg`)"
      :alt="alt"
      :loading="eager ? 'eager' : 'lazy'"
      decoding="async"
      :fetchpriority="eager ? 'high' : 'auto'"
    />
    <img
      class="themed-svg-img themed-svg-dark"
      :src="withBase(`/assets/svg/${name}-dark.svg`)"
      :alt="alt"
      :loading="eager ? 'eager' : 'lazy'"
      decoding="async"
      :fetchpriority="eager ? 'high' : 'auto'"
    />
    <figcaption v-if="caption" class="themed-svg-caption">{{ caption }}</figcaption>
  </figure>
</template>

<script setup>
import { withBase } from 'vitepress'

defineProps({
  name: { type: String, required: true },
  alt: { type: String, required: true },
  caption: { type: String, default: '' },
  eager: { type: Boolean, default: false }
})
</script>
