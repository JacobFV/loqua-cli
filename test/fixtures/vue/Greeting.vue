<script setup lang="ts">
import { computed } from "vue";
import { useGenericTranslation } from "@generic-translation/vue";

const props = defineProps<{ name: string; count: number }>();
const tr = useGenericTranslation();
const title = computed(() => tr("Welcome, {name}!", { name: props.name }));
const saved = tr("Saved", { $context: "toast" });
</script>

<template>
  <section :aria-label="tr('Greeting card')">
    <h1>{{ title }}</h1>
    <!-- "}}" would end a {{ }} interpolation, so ICU plurals go in attribute bindings. -->
    <p v-text="tr('You have {count, plural, one {# new message} other {# new messages}}.', { count })"></p>
    <button :title="$t('Save your changes')" @click="notify(tr('Saved', { $context: 'toast' }))">
      {{ $t("Save") }}
    </button>
    <ul>
      <li v-for="item in items" :key="item.id">{{ tr(`Item`) }}</li>
    </ul>
    <p>{{ name }}</p>
  </section>
</template>

<style scoped>
h1 { color: red; }
</style>
