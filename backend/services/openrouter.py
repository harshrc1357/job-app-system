import httpx
import logging
import os
import time
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)

OPENROUTER_API_KEY = os.getenv("OPENROUTER_API_KEY", "")
BASE_URL = "https://openrouter.ai/api/v1"

AVAILABLE_MODELS = [
    {"id": "deepseek/deepseek-v4-flash",             "label": "DeepSeek v4 Flash (Recommended)"},
    {"id": "deepseek/deepseek-v4-pro",               "label": "DeepSeek v4 Pro (High Reasoning)"},
    {"id": "openai/gpt-oss-120b:free",               "label": "GPT-OSS 120B (Free)"},
    {"id": "moonshotai/kimi-k2.6:free",              "label": "Kimi k2.6 (Free)"},
    {"id": "google/gemma-4-31b-it:free",             "label": "Gemma 4 31B (Free)"},
    {"id": "nvidia/nemotron-3-ultra-550b-a55b:free", "label": "Nemotron Ultra 550B (Free)"},
    {"id": "nvidia/nemotron-3-super-120b-a12b:free", "label": "Nemotron Super 120B (Free)"},
]

from langsmith import traceable
from langchain_openai import ChatOpenAI
from langchain_core.messages import SystemMessage, HumanMessage, AIMessage

DEFAULT_MODEL = AVAILABLE_MODELS[0]["id"]


@traceable(run_type="llm")
async def chat_completion(
    model: str,
    messages: list,
    max_tokens: int = 8000,
    temperature: float = 0.2,
    reasoning_effort: str = "high",
) -> str:
    if not OPENROUTER_API_KEY:
        raise ValueError("OPENROUTER_API_KEY not set in .env file")

    start_total = time.perf_counter()
    logger.info(
        "OpenRouter request via Langchain → model=%s, messages=%d, max_tokens=%d, temp=%.2f",
        model, len(messages), max_tokens, temperature,
    )

    # Convert dict messages to Langchain BaseMessage objects
    lc_messages = []
    for msg in messages:
        if isinstance(msg, dict):
            role = msg.get("role")
            content = msg.get("content", "")
            if role == "system":
                lc_messages.append(SystemMessage(content=content))
            elif role == "user":
                lc_messages.append(HumanMessage(content=content))
            elif role == "assistant":
                lc_messages.append(AIMessage(content=content))
            else:
                lc_messages.append(HumanMessage(content=content))
        else:
            lc_messages.append(msg)

    # Enable high reasoning effort for DeepSeek v4 models
    # extra_body must be a top-level ChatOpenAI kwarg, not nested in model_kwargs,
    # to avoid the "Parameters {'extra_body'} should be specified explicitly" warning.
    llm_kwargs: dict = {
        "model": model,
        "api_key": OPENROUTER_API_KEY,
        "base_url": BASE_URL,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "max_retries": 5,
        "default_headers": {
            "HTTP-Referer": "http://localhost:8000",
            "X-Title": "Job Application System",
        },
    }
    if "deepseek-v4" in model:
        llm_kwargs["extra_body"] = {"reasoning_effort": reasoning_effort}

    llm = ChatOpenAI(**llm_kwargs)

    start_invoke = time.perf_counter()
    response = await llm.ainvoke(lc_messages)
    invoke_elapsed = time.perf_counter() - start_invoke
    
    # Langchain sometimes returns a list of blocks for response.content
    content = response.content
    if isinstance(content, list):
        text_parts = []
        for block in content:
            if isinstance(block, str):
                text_parts.append(block)
            elif isinstance(block, dict) and "text" in block:
                text_parts.append(block["text"])
        content = "".join(text_parts)
    elif not isinstance(content, str):
        content = str(content)

    total_elapsed = time.perf_counter() - start_total
    logger.info("OpenRouter response received — %d chars, invoke=%.2fs, total=%.2fs", 
                len(content), invoke_elapsed, total_elapsed)
    
    # Check for usage metadata in response
    if hasattr(response, 'usage_metadata') and response.usage_metadata:
        usage = response.usage_metadata
        logger.info("Token usage: input=%s, output=%s, reasoning=%s, total=%s",
                    usage.get('input_tokens'), usage.get('output_tokens'), 
                    usage.get('reasoning_tokens'), usage.get('total_tokens'))
    elif hasattr(response, 'response_metadata') and response.response_metadata:
        # OpenRouter sometimes puts usage in response_metadata
        meta = response.response_metadata
        if 'token_usage' in meta:
            usage = meta['token_usage']
            logger.info("Token usage (metadata): input=%s, output=%s, reasoning=%s, total=%s",
                        usage.get('prompt_tokens'), usage.get('completion_tokens'),
                        usage.get('reasoning_tokens'), usage.get('total_tokens'))
    
    return content
