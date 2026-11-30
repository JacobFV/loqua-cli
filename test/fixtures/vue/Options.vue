<template>
  <p>{{ t('Options API text') }}</p>
  <p v-if="ok">{{ t(dynamicKey) }}</p>
</template>

<script>
import { useGenericTranslation } from "@generic-translation/vue";

export default {
  setup() {
    const t = useGenericTranslation();
    return { t, msg: t("From setup()") };
  },
};
</script>
