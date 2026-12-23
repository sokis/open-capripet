<script setup lang="ts">
import DefaultTheme from "vitepress/theme";
import PetHeroImage from "./PetHeroImage.vue";
</script>

<template>
  <DefaultTheme.Layout>
    <template #home-hero-image>
      <PetHeroImage />
    </template>
  </DefaultTheme.Layout>
</template>
