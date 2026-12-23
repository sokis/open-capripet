<script setup lang="ts">
function showStaticImage(event: Event) {
  const image = event.target as HTMLImageElement;
  if (image.src.endsWith("/pet-full.png")) return;
  image.src = "/pet-full.png";
}
</script>

<template>
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="/pet-full.png" />
    <img
      class="image-src wiki-pet-image"
      src="/pet-idle.webp"
      alt="完整的小羯桌宠形象"
      @error="showStaticImage"
    />
  </picture>
</template>
