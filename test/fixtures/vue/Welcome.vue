<script setup lang="ts">
import { T, Var } from "@generic-translation/vue";
defineProps<{ name: string }>();
</script>

<template>
  <header>
    <T context="page header">
      Welcome to <strong>Generic Translation</strong>, <Var name="name">{{ name }}</Var>!
    </T>
  </header>
</template>
