<script setup lang="ts">
import { T, Var } from "@loqua/vue";
defineProps<{ name: string }>();
</script>

<template>
  <header>
    <T context="page header">
      Welcome to <strong>Loqua</strong>, <Var name="name">{{ name }}</Var>!
    </T>
  </header>
</template>
